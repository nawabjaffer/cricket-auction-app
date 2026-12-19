import collections
import hmac
import json
import hashlib
import os
import queue
import re
import shutil
import ssl
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

import obspython as obs

CONTROL = "Cricket Super Movements Control"
PLAYLIST = "Cricket Match Highlights VLC"
MEDIA_EXTENSIONS = {".mp4", ".mkv", ".mov", ".flv", ".ts", ".webm"}
MIME_TYPES = {".mp4": "video/mp4", ".mkv": "video/x-matroska", ".mov": "video/quicktime",
              ".flv": "video/x-flv", ".ts": "video/mp2t", ".webm": "video/webm"}
GCS_HOST = "storage.googleapis.com"
GCS_API = "https://" + GCS_HOST
GCS_SCOPE = "https://www.googleapis.com/auth/devstorage.read_write"
GOOGLE_PROVIDER = "google-service-account"
HMAC_PROVIDER = "hmac"
PROFILE_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
REGION_PATTERN = re.compile(r"^[a-z0-9-]{1,32}$")
ACCESS_KEY_PATTERN = re.compile(r"^[A-Za-z0-9/+=._-]{8,128}$")
SECRET_PATTERN = re.compile(r"^[^\s]{16,256}$")
ENDPOINT_PATH = re.compile(r"^(/[A-Za-z0-9._~-]+)*$")
SERVICE_ACCOUNT_KEYS = ("type", "project_id", "private_key_id", "private_key", "client_email", "client_id", "token_uri")
CLOUD_ROOT = "highlights"
SIGNED_URL_SECONDS = 6 * 3600
UPLOAD_LOG_LIMIT = 40
DOWNLOAD_CHUNK_BYTES = 1024 * 1024
BUCKET_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$")
OBJECT_SEGMENT = re.compile(r"^[A-Za-z0-9 ._()-]{1,200}$")
NOT_CONFIGURED = ("Cloud highlight storage is disabled: authorization is not configured on the OBS computer "
                  "(Admin > Highlights > Cloud credentials, or OBS Tools > Scripts > service-account key file and bucket)")
results = queue.Queue()
uploads = queue.Queue()
upload_worker = None
upload_lock = threading.Lock()
upload_log = collections.OrderedDict()
upload_seq = int(time.time() * 1000)
cloud_auth = None
script_cloud = ("", "", "default")
cache_jobs = queue.Queue(maxsize=100)
cache_pending = set()
cache_lock = threading.Lock()
cache_worker = None
loaded = False
playlist_signature = None
playback = None
last_heartbeat = 0
CLIP = "Cricket Highlight Clip"
STATS = "Cricket Highlight Stats"
INTRO = "Cricket Franchise Intro"
MEDIA_STATE_ENDED = 6
MEDIA_STATE_ERROR = 7


def script_description():
    return ("Highlights Management System helper. Stores tagged highlights in a local library, optionally archives them in "
            "a private Google Storage or S3-compatible bucket using credentials kept on this computer, and plays highlight or "
            "interruption packages at normal speed with franchise intros. Also supports Super Movements and VLC playlists. "
            "Enable the flags and run Cricket Match Setup in the app.")


def safe_name(value):
    text = str(value)
    label = re.sub(r"[^A-Za-z0-9 _-]", "_", text).strip(" .")[:60] or "unknown"
    return label + "-" + hashlib.sha256(text.encode()).hexdigest()[:12]


def library_root(directory, namespace, match_id, library_directory=None):
    if not namespace or not match_id or not (directory or library_directory):
        raise ValueError("Replay directory, tenant namespace and match are required")
    base = Path(library_directory).resolve() if library_directory else Path(directory).resolve().parent / "Highlight Library"
    return base / safe_name(namespace) / safe_name(match_id)


def atomic_json(path, value):
    partial = path.with_suffix(".json.partial")
    partial.write_text(json.dumps(value), encoding="utf-8")
    os.replace(partial, path)


def read_manifest(root):
    manifest = root / "manifest.json"
    return json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else []


def ssl_context():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


def now_ms():
    return int(time.time() * 1000)


def normalize_endpoint(value):
    """Accepts https://host[:port][/path] only, so credentials can never be sent to a plaintext or credential-bearing URL."""
    text = str(value or GCS_API).strip()
    parts = urlsplit(text)
    try:
        port = parts.port
    except ValueError:
        port = -1
    if (parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment
            or "?" in text or "#" in text or port == -1 or any(char.isspace() or char == "\\" for char in text)
            or not ENDPOINT_PATH.match(parts.path.rstrip("/"))):
        raise ValueError("Storage endpoint must be an https URL without credentials, query or fragment")
    host = parts.hostname.lower()
    netloc = ("[" + host + "]" if ":" in host else host) + (":" + str(port) if port and port != 443 else "")
    return "https://" + netloc + parts.path.rstrip("/")


def fingerprint(*values):
    return hashlib.sha256("\n".join(str(value) for value in values).encode()).hexdigest()[:16]


class GoogleStorageAuth:
    """Service-account credential that stays on the OBS computer. It is never written to OBS sources or the database."""

    provider = GOOGLE_PROVIDER

    def __init__(self, credentials_file, bucket, profile="default", endpoint=GCS_API, info=None, source="script"):
        self.credentials_file = str(credentials_file or "").strip()
        self.info = dict(info) if info else None
        self.bucket = str(bucket or "").strip()
        self.profile = str(profile or "").strip() or "default"
        self.region = "auto"
        self.source = source
        self.endpoint = GCS_API
        self._credentials = None
        self._lock = threading.Lock()
        self.error = self._check(endpoint)

    def _check(self, endpoint):
        if not (self.credentials_file or self.info) or not self.bucket:
            return NOT_CONFIGURED
        if not BUCKET_PATTERN.match(self.bucket):
            return "Invalid Google Storage bucket configured on the OBS computer"
        try:
            self.endpoint = normalize_endpoint(endpoint)
        except ValueError as error:
            return str(error)
        if not self.info and not Path(self.credentials_file).is_file():
            return "Google Storage service-account key file was not found on the OBS computer"
        try:
            import google.auth.transport.requests  # noqa: F401
            import google.oauth2.service_account  # noqa: F401
        except ImportError:
            return "Install Google auth for OBS Python: pip install google-auth requests certifi"
        return ""

    @property
    def ready(self):
        return not self.error

    @property
    def identity(self):
        if self.info:
            return str(self.info.get("client_email", ""))
        return Path(self.credentials_file).name if self.credentials_file else ""

    @property
    def fingerprint(self):
        if self.info:
            return fingerprint(self.provider, self.info.get("client_email"), self.info.get("private_key_id") or self.info.get("private_key"))
        return fingerprint(self.provider, self.credentials_file) if self.credentials_file else ""

    def _load(self):
        if self._credentials is None:
            from google.oauth2 import service_account
            if self.info:
                self._credentials = service_account.Credentials.from_service_account_info(self.info, scopes=[GCS_SCOPE])
            else:
                self._credentials = service_account.Credentials.from_service_account_file(self.credentials_file, scopes=[GCS_SCOPE])
        return self._credentials

    def token(self):
        with self._lock:
            credentials = self._load()
            if not credentials.valid:
                from google.auth.transport.requests import Request as AuthRequest
                credentials.refresh(AuthRequest())
            return credentials.token

    def sign(self, payload):
        with self._lock:
            return self._load().signer.sign(payload)

    @property
    def email(self):
        with self._lock:
            return self._load().service_account_email


class HmacStorageAuth:
    """S3-compatible access key (Google Storage HMAC interop, AWS S3, Cloudflare R2, MinIO) signed with AWS SigV4."""

    provider = HMAC_PROVIDER

    def __init__(self, access_key_id, secret_access_key, bucket, profile="default", endpoint=GCS_API, region="auto", source="admin"):
        self.access_key_id = str(access_key_id or "").strip()
        self._secret = str(secret_access_key or "").strip()
        self.bucket = str(bucket or "").strip()
        self.profile = str(profile or "").strip() or "default"
        self.region = str(region or "auto").strip() or "auto"
        self.source = source
        self.endpoint = GCS_API
        self.error = self._check(endpoint)

    def _check(self, endpoint):
        if not self.access_key_id or not self._secret or not self.bucket:
            return NOT_CONFIGURED
        if not BUCKET_PATTERN.match(self.bucket):
            return "Invalid storage bucket configured on the OBS computer"
        if not ACCESS_KEY_PATTERN.match(self.access_key_id) or not SECRET_PATTERN.match(self._secret):
            return "Invalid access key ID or secret"
        if not REGION_PATTERN.match(self.region):
            return "Invalid storage region"
        try:
            self.endpoint = normalize_endpoint(endpoint)
        except ValueError as error:
            return str(error)
        return ""

    @property
    def ready(self):
        return not self.error

    @property
    def identity(self):
        key = self.access_key_id
        return key[:4] + "..." + key[-4:] if len(key) > 8 else ""

    @property
    def fingerprint(self):
        return fingerprint(self.provider, self.access_key_id, self._secret) if self.access_key_id else ""

    def signing_key(self, day):
        key = ("AWS4" + self._secret).encode()
        for part in (day, self.region, "s3", "aws4_request"):
            key = hmac.new(key, part.encode(), hashlib.sha256).digest()
        return key

    def sign(self, day, string_to_sign):
        return hmac.new(self.signing_key(day), string_to_sign.encode(), hashlib.sha256).hexdigest()


def auth_endpoint(auth):
    return getattr(auth, "endpoint", GCS_API)


def auth_provider(auth):
    return getattr(auth, "provider", GOOGLE_PROVIDER)


def object_uri(auth, object_path):
    """Path-style object URI below the configured endpoint (shared by signing and HMAC requests)."""
    return urlsplit(auth_endpoint(auth)).path + "/" + quote(auth.bucket, safe="") + "/" + quote(object_path, safe="/~")


def configure_cloud(credentials_file, bucket, profile="default"):
    """Script-property fallback; admin-delivered credentials stored on this computer take precedence."""
    global cloud_auth, script_cloud
    script_cloud = (credentials_file, bucket, profile)
    stored = load_stored_credentials()
    cloud_auth = stored or GoogleStorageAuth(credentials_file, bucket, profile)


def cloud_status():
    auth = cloud_auth
    if not auth:
        return {"ready": False, "bucket": "", "error": NOT_CONFIGURED}
    return {"ready": auth.ready, "bucket": auth.bucket, "error": auth.error, "profile": auth.profile,
            "provider": auth_provider(auth), "endpoint": auth_endpoint(auth), "region": getattr(auth, "region", "auto"),
            "identity": auth.identity, "fingerprint": auth.fingerprint, "source": getattr(auth, "source", "script")}


def require_cloud(bucket, auth=None):
    """Returns the host credential, refusing uploads when it is missing or authorizes a different bucket."""
    auth = auth or cloud_auth
    if not auth or not auth.ready:
        raise PermissionError(auth.error if auth else NOT_CONFIGURED)
    if bucket and bucket != auth.bucket:
        raise PermissionError("Bucket mismatch: the OBS computer is authorized for " + auth.bucket + ", not " + str(bucket))
    return auth


def authorize_cloud(config, auth=None):
    endpoint = normalize_endpoint(config.get("endpoint") or GCS_API)
    auth = require_cloud(config.get("bucket"), auth)
    if endpoint != auth_endpoint(auth):
        raise ValueError("Unsupported storage endpoint: the OBS computer is authorized for " + auth_endpoint(auth))
    if config.get("provider") and config["provider"] != auth_provider(auth):
        raise PermissionError("Credential type mismatch: the OBS computer holds " + auth_provider(auth) + " credentials")
    if config.get("credentialProfile", "default") != getattr(auth, "profile", "default"):
        raise PermissionError("Credential profile does not match the credentials stored on the OBS computer")
    return auth


def credential_root():
    """OBS-linked folder: <OBS config>/cricket-hms/credentials (override with CRICKET_HMS_CREDENTIAL_DIR)."""
    override = os.environ.get("CRICKET_HMS_CREDENTIAL_DIR")
    if override:
        return Path(override)
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support" / "obs-studio"
    elif os.name == "nt":
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "obs-studio"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "obs-studio"
    return base / "cricket-hms" / "credentials"


def credential_file(profile):
    if not PROFILE_PATTERN.match(str(profile or "")):
        raise ValueError("Credential profile must be 1-64 letters, numbers, - or _")
    return credential_root() / (profile + ".json")


def write_secret_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        pass
    partial = path.with_name(path.name + "." + uuid.uuid4().hex + ".partial")
    handle = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(value, stream)
        os.replace(partial, path)
    finally:
        partial.unlink(missing_ok=True)


def validate_credential_record(raw):
    """Normalizes an admin credential payload, keeping only the fields needed to authenticate."""
    if not isinstance(raw, dict):
        raise ValueError("Credential payload is missing")
    profile = str(raw.get("profile") or "default")
    credential_file(profile)
    bucket = str(raw.get("bucket") or "").strip()
    if not BUCKET_PATTERN.match(bucket):
        raise ValueError("Invalid storage bucket")
    record = {"provider": raw.get("provider"), "profile": profile, "bucket": bucket,
              "endpoint": normalize_endpoint(raw.get("endpoint") or GCS_API), "storedAt": now_ms()}
    if record["provider"] == GOOGLE_PROVIDER:
        account = raw.get("serviceAccount")
        if isinstance(account, str):
            try:
                account = json.loads(account)
            except ValueError:
                raise ValueError("Service-account key is not valid JSON") from None
        if (not isinstance(account, dict) or account.get("type") != "service_account"
                or "@" not in str(account.get("client_email", "")) or "PRIVATE KEY" not in str(account.get("private_key", ""))):
            raise ValueError("Service-account key must be a Google service_account JSON key with client_email and private_key")
        record["serviceAccount"] = {key: str(account[key]) for key in SERVICE_ACCOUNT_KEYS if account.get(key)}
    elif record["provider"] == HMAC_PROVIDER:
        record.update(accessKeyId=str(raw.get("accessKeyId") or "").strip(), secretAccessKey=str(raw.get("secretAccessKey") or "").strip(),
                      region=str(raw.get("region") or "auto").strip())
    else:
        raise ValueError("Unsupported credential type")
    return record


def build_auth(record):
    if record.get("provider") == GOOGLE_PROVIDER:
        return GoogleStorageAuth(None, record["bucket"], record["profile"], record["endpoint"], record["serviceAccount"], "admin")
    if record.get("provider") == HMAC_PROVIDER:
        return HmacStorageAuth(record["accessKeyId"], record["secretAccessKey"], record["bucket"], record["profile"],
                               record["endpoint"], record.get("region", "auto"))
    raise ValueError("Unsupported credential type")


def load_stored_credentials():
    """Loads the active admin-delivered credential from the OBS-linked folder, or None when there is none."""
    try:
        marker = credential_root() / "active.json"
        if not marker.is_file():
            return None
        profile = json.loads(marker.read_text(encoding="utf-8")).get("profile")
        return build_auth(json.loads(credential_file(profile).read_text(encoding="utf-8")))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        obs.script_log(obs.LOG_WARNING, "Stored cloud credentials could not be loaded: " + str(error))
        return None


def store_credentials(raw):
    global cloud_auth
    record = validate_credential_record(raw)
    auth = build_auth(record)
    if not auth.ready:
        raise ValueError(auth.error)
    if record["provider"] == GOOGLE_PROVIDER:
        try:
            auth.email
        except Exception:
            raise ValueError("Service-account private key could not be loaded") from None
    write_secret_json(credential_file(record["profile"]), record)
    atomic_json(credential_root() / "active.json", {"profile": record["profile"]})
    cloud_auth = auth
    return cloud_status()


def remove_credentials(profile):
    global cloud_auth
    path = credential_file(str(profile or "default"))
    path.unlink(missing_ok=True)
    marker = credential_root() / "active.json"
    try:
        if json.loads(marker.read_text(encoding="utf-8")).get("profile") == path.stem:
            marker.unlink(missing_ok=True)
    except (OSError, ValueError, AttributeError):
        pass
    if cloud_auth is None or getattr(cloud_auth, "source", "") != "script":
        cloud_auth = GoogleStorageAuth(*script_cloud)
    return cloud_status()


def handle_credentials(control, request):
    """Applies an admin credential request. The caller has already removed the secret from the control text."""
    request = request if isinstance(request, dict) else {}
    if request.get("action") == "remove":
        status = remove_credentials(request.get("profile"))
    else:
        status = store_credentials(request)
    control.update(status="completed", error="", credentialResult={"fingerprint": status.get("fingerprint", ""),
                                                                   "profile": status.get("profile", ""), "ready": status["ready"]})


def validate_object_path(path, namespace, match_id):
    """Keeps every cloud object inside highlights/<prefix>/<tenant namespace>/<match>/."""
    parts = str(path).split("/")
    scope = "/" + str(namespace).strip("/") + "/" + str(match_id) + "/"
    if (parts[0] != CLOUD_ROOT or len(parts) < 4 or not all(OBJECT_SEGMENT.match(part) and part not in (".", "..") for part in parts)
            or scope not in "/" + "/".join(parts[1:])):
        raise ValueError("Cloud object path is outside the highlights archive for this match")
    return path


def cloud_object_path(prefix, namespace, match_id, category, filename):
    parts = [str(part).strip("/") for part in (prefix, namespace, match_id, category, filename)]
    return validate_object_path("/".join(part for part in parts if part), namespace, match_id)


def gcs_request(method, url, auth, opener=None, data=None, headers=None, timeout=60):
    request = Request(url, data=data, method=method, headers=dict(headers or {}, Authorization="Bearer " + auth.token()))
    with (opener or urlopen)(request, timeout=timeout, context=ssl_context()) as response:
        return response.read()


def sigv4_request(auth, method, object_path, now=None):
    """Header-signed SigV4 request for an S3-compatible endpoint (payload is streamed, so it is UNSIGNED-PAYLOAD)."""
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    scope = stamp[:8] + "/" + auth.region + "/s3/aws4_request"
    uri = object_uri(auth, object_path)
    headers = {"host": urlsplit(auth.endpoint).netloc, "x-amz-content-sha256": "UNSIGNED-PAYLOAD", "x-amz-date": stamp}
    signed = ";".join(sorted(headers))
    canonical = "\n".join((method, uri, "", "".join(key + ":" + headers[key] + "\n" for key in sorted(headers)), signed, "UNSIGNED-PAYLOAD"))
    signature = auth.sign(stamp[:8], "\n".join(("AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest())))
    headers["Authorization"] = ("AWS4-HMAC-SHA256 Credential=" + auth.access_key_id + "/" + scope + ", SignedHeaders=" + signed
                                + ", Signature=" + signature)
    headers.pop("host")
    return "https://" + urlsplit(auth.endpoint).netloc + uri, headers


def storage_send(request, opener=None, timeout=60):
    with (opener or urlopen)(request, timeout=timeout, context=ssl_context()) as response:
        return response.read()


def cloud_upload(auth, object_path, handle, headers, opener=None, timeout=900):
    if auth_provider(auth) == HMAC_PROVIDER:
        url, signed = sigv4_request(auth, "PUT", object_path)
        return storage_send(Request(url, data=handle, method="PUT", headers=dict(headers, **signed)), opener, timeout)
    url = (auth_endpoint(auth) + "/upload/storage/v1/b/" + quote(auth.bucket, safe="") + "/o?uploadType=media&name="
           + quote(object_path, safe=""))
    return gcs_request("POST", url, auth, opener, handle, headers, timeout=timeout)


def cloud_delete(auth, object_path, opener=None):
    if auth_provider(auth) == HMAC_PROVIDER:
        url, signed = sigv4_request(auth, "DELETE", object_path)
        return storage_send(Request(url, method="DELETE", headers=signed), opener)
    return gcs_request("DELETE", auth_endpoint(auth) + "/storage/v1/b/" + quote(auth.bucket, safe="") + "/o/" + quote(object_path, safe=""),
                       auth, opener)


def signed_url(auth, object_path, expires=SIGNED_URL_SECONDS, now=None):
    """V4 signed GET URL, generated on the host so OBS can stream or download a private object in chunks."""
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    hmac_auth = auth_provider(auth) == HMAC_PROVIDER
    prefix, algorithm = ("X-Amz-", "AWS4-HMAC-SHA256") if hmac_auth else ("X-Goog-", "GOOG4-RSA-SHA256")
    scope = stamp[:8] + ("/" + auth.region + "/s3/aws4_request" if hmac_auth else "/auto/storage/goog4_request")
    identity = auth.access_key_id if hmac_auth else auth.email
    host = urlsplit(auth_endpoint(auth)).netloc
    canonical_uri = object_uri(auth, object_path)
    query = {prefix + "Algorithm": algorithm, prefix + "Credential": identity + "/" + scope,
             prefix + "Date": stamp, prefix + "Expires": str(expires), prefix + "SignedHeaders": "host"}
    canonical_query = "&".join(quote(key, safe="") + "=" + quote(value, safe="") for key, value in sorted(query.items()))
    canonical_request = "\n".join(("GET", canonical_uri, canonical_query, "host:" + host + "\n", "host", "UNSIGNED-PAYLOAD"))
    string_to_sign = "\n".join((algorithm, stamp, scope, hashlib.sha256(canonical_request.encode()).hexdigest()))
    signature = auth.sign(stamp[:8], string_to_sign) if hmac_auth else auth.sign(string_to_sign.encode()).hex()
    return "https://" + host + canonical_uri + "?" + canonical_query + "&" + prefix + "Signature=" + signature


def report_upload(job, cloud, local=None):
    """Records storage progress for the Control Dock, which writes it to the database. The host never writes RTDB."""
    global upload_seq
    stamp = now_ms()
    event = {"namespace": job["namespace"], "matchId": job["matchId"], "captureId": job["captureId"],
             "cloud": dict(cloud, updatedAt=stamp)}
    if "error" in event["cloud"]:
        event["cloud"]["error"] = str(event["cloud"]["error"])[:500]
    if local:
        event["local"] = dict(local, updatedAt=stamp)
    with upload_lock:
        upload_seq = max(upload_seq + 1, stamp)
        event["seq"] = upload_seq
        key = (event["namespace"], event["matchId"], event["captureId"])
        upload_log.pop(key, None)
        upload_log[key] = event
        while len(upload_log) > UPLOAD_LOG_LIMIT:
            upload_log.popitem(last=False)
    return event


def upload_log_snapshot():
    with upload_lock:
        return sorted(upload_log.values(), key=lambda event: event["seq"])


def upload_asset(job, opener=None, auth=None):
    """Uploads one library file to the private Google Storage archive with the host service-account credential."""
    path = Path(job["path"])
    object_path = ""
    try:
        auth = authorize_cloud(job["cloud"], auth)
        object_path = cloud_object_path(job["cloud"].get("pathPrefix", ""), job["namespace"], job["matchId"], job["category"], path.name)
        report_upload(job, {"status": "uploading", "path": object_path})
        for attempt in range(3):
            try:
                with path.open("rb") as handle:
                    cloud_upload(auth, object_path, handle, {
                        "Content-Type": MIME_TYPES.get(path.suffix.lower(), "application/octet-stream"),
                        "Content-Length": str(path.stat().st_size)}, opener)
                break
            except (URLError, OSError) as error:
                if attempt == 2 or (isinstance(error, HTTPError) and error.code < 500 and error.code != 429):
                    raise
                time.sleep(2 ** attempt)
        local = None
        if job.get("deleteLocal"):
            for copy in [path] + [Path(link) for link in job.get("links", [])]:
                copy.unlink(missing_ok=True)
            local = {"status": "deleted"}
        return report_upload(job, {"status": "uploaded", "path": object_path}, local)
    except Exception as error:
        failure = {"status": "error", "error": str(error)}
        if object_path:
            failure["path"] = object_path
        obs.script_log(obs.LOG_WARNING, "Highlight upload failed: " + str(error))
        return report_upload(job, failure)


def delete_cloud_objects(control, opener=None, auth=None):
    """Retention: deletes expired archive objects with the host credential and reports them as expired."""
    request_id = control.get("requestId")
    try:
        auth = authorize_cloud(control, auth)
        deleted, failed = [], []
        for item in control.get("objects", [])[:500]:
            job = {"namespace": control["namespace"], "matchId": control["matchId"], "captureId": str(item.get("id", ""))}
            try:
                path = validate_object_path(str(item.get("path") or ""), control["namespace"], control["matchId"])
                try:
                    cloud_delete(auth, path, opener)
                except HTTPError as error:
                    if error.code != 404:
                        raise
                report_upload(job, {"status": "expired", "path": path})
                deleted.append(job["captureId"])
                if control.get("libraryDirectory") or control.get("replayDirectory"):
                    remove_cached_clip(control, auth, path)
            except Exception as error:
                failed.append({"id": job["captureId"], "error": str(error)[:200]})
        results.put({"requestId": request_id, "status": "completed", "deleted": deleted, "failed": failed, "error": ""})
    except Exception as error:
        results.put({"requestId": request_id, "status": "error", "error": str(error)})


def upload_loop():
    while True:
        job = uploads.get()
        if job is None:
            return
        upload_asset(job)


def queue_upload(root, path, cloud, scope, delete_local=False, links=()):
    path = Path(path).resolve(strict=True)
    if not path.is_relative_to(root) or path.suffix.lower() not in MEDIA_EXTENSIONS:
        raise ValueError("Upload path is outside the highlight library")
    job = dict(scope, path=str(path), category=path.parent.relative_to(root).as_posix(), cloud=cloud,
               deleteLocal=bool(delete_local), links=[str(link) for link in links])
    report_upload(job, {"status": "queued"})
    uploads.put(job)


def copy_highlight(saved_path, request_id, control):
    partial = None
    try:
        uuid.UUID(request_id)
        event = control["capture"]
        storage = control.get("storage") or {}
        local = storage.get("local") or {"enabled": True}
        source = Path(saved_path).resolve(strict=True)
        if source.suffix.lower() not in MEDIA_EXTENSIONS:
            raise ValueError("Unsupported replay format")
        directory = Path(control["replayDirectory"]).resolve()
        if source.parent != directory:
            raise ValueError("Saved replay is outside the configured replay directory")
        root = library_root(directory, control["namespace"], event["matchId"], local.get("libraryDirectory"))
        category = "Players" if event["type"] in ("four", "six") else "Wickets"
        if event["type"] == "fielding":
            category = "Best Fielding"
        folder = root / category
        if category == "Players":
            folder /= safe_name(event["playerName"]) + "-" + safe_name(event["playerId"])
        folder.mkdir(parents=True, exist_ok=True)
        destination = folder / (safe_name(event["id"]) + source.suffix)
        partial = destination.with_suffix(destination.suffix + ".partial")
        shutil.copy2(source, partial)
        os.replace(partial, destination)
        links = []
        for flag, name in (("brilliantCatch", "Best Catches"), ("brilliantFielding", "Best Fielding")):
            if event.get(flag):
                best = root / name
                best.mkdir(parents=True, exist_ok=True)
                tagged = best / destination.name
                if tagged != destination:
                    links.append(tagged)
                    if not tagged.exists():
                        os.link(destination, tagged)
        relative = destination.relative_to(root).as_posix()
        entries = [item for item in read_manifest(root) if item["id"] != event["id"]] + [dict(event, path=relative)]
        atomic_json(root / "manifest.json", sorted(entries, key=lambda item: item["timestamp"]))
        if storage.get("cloud"):
            # The host copy is only removed after a confirmed upload, so a missing credential never loses a clip.
            scope = {"namespace": control["namespace"], "matchId": event["matchId"], "captureId": event["id"]}
            queue_upload(root, destination, storage["cloud"], scope, not local.get("enabled", True), links)
        results.put({"requestId": request_id, "status": "saved", "savedPath": relative, "error": ""})
    except Exception as error:
        if partial:
            try:
                partial.unlink(missing_ok=True)
            except OSError as cleanup_error:
                obs.script_log(obs.LOG_WARNING, str(cleanup_error))
        results.put({"requestId": request_id, "status": "error", "error": str(error)})


def sync_uploads(control):
    """Re-queues uploads for clips that failed or predate Google Storage being enabled."""
    root = library_root(control.get("replayDirectory"), control["namespace"], control["matchId"], control.get("libraryDirectory"))
    lookup = {item["id"]: item.get("path") for item in read_manifest(root)}
    authorize_cloud(control)
    queued = 0
    for item in control.get("items", []):
        relative = item.get("path") or lookup.get(item.get("id"))
        scope = {"namespace": control["namespace"], "matchId": control["matchId"], "captureId": str(item.get("id", ""))}
        try:
            if not relative:
                raise ValueError("No local copy of this clip exists in the highlight library")
            cloud = {key: control[key] for key in ("bucket", "endpoint", "provider", "credentialProfile", "pathPrefix") if key in control}
            queue_upload(root, (root / relative), cloud,
                         scope, control.get("deleteLocal"))
            queued += 1
        except (OSError, ValueError) as error:
            report_upload(scope, {"status": "error", "error": str(error)})
    return queued


def local_clip(root, relative):
    if relative:
        candidate = (root / relative).resolve()
        if candidate.is_relative_to(root) and candidate.suffix.lower() in MEDIA_EXTENSIONS and candidate.is_file():
            return candidate
    return None


def cached_clip_path(root, bucket, object_path):
    parts = object_path.split("/")
    basename = Path(parts[-1])
    if basename.suffix.lower() not in MEDIA_EXTENSIONS:
        raise ValueError("Unsupported cloud highlight format")
    cache = root / "Cloud Cache" / safe_name(bucket)
    folder = safe_name(parts[-2]) if len(parts) >= 2 else "Clips"
    digest = hashlib.sha256(object_path.encode()).hexdigest()[:24]
    destination = cache / folder / (safe_name(basename.stem)[:36] + "-" + digest + basename.suffix.lower())
    if not destination.resolve().is_relative_to(root.resolve()):
        raise ValueError("Cloud cache path is outside the highlight library")
    return destination


def remove_cached_clip(control, auth, path):
    try:
        root = library_root(control.get("replayDirectory"), control["namespace"], control["matchId"], control.get("libraryDirectory"))
        cached_clip_path(root, auth.bucket, path).unlink(missing_ok=True)
    except (OSError, ValueError) as error:
        obs.script_log(obs.LOG_WARNING, "Expired highlight cache cleanup failed: " + str(error))


def download_cached_clip(auth, object_path, destination, opener=None):
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + "." + uuid.uuid4().hex + ".partial")
    try:
        request = Request(signed_url(auth, object_path), headers={"Accept-Encoding": "identity"})
        with (opener or urlopen)(request, timeout=30, context=ssl_context()) as response, partial.open("xb") as handle:
            size = int(response.headers["Content-Length"])
            remaining = size
            while remaining > 0:
                chunk = response.read(min(DOWNLOAD_CHUNK_BYTES, remaining))
                if not chunk:
                    break
                handle.write(chunk)
                remaining -= len(chunk)
            if size <= 0 or remaining != 0:
                raise ValueError("Cloud highlight download was incomplete")
        os.replace(partial, destination)
    finally:
        partial.unlink(missing_ok=True)


def queue_cache(control, auth=None):
    auth = authorize_cloud(control, auth)
    scope = (control["namespace"], control["matchId"])
    root = library_root(control.get("replayDirectory"), *scope, control.get("libraryDirectory"))
    lookup = {item["id"]: item.get("path") for item in read_manifest(root)}
    queued = 0
    for item in control.get("items", []):
        if cache_jobs.full():
            break
        if not item.get("cloudPath") or local_clip(root, item.get("path") or lookup.get(item.get("id"))):
            continue
        try:
            path = validate_object_path(item["cloudPath"], *scope)
            destination = cached_clip_path(root, auth.bucket, path)
        except ValueError as error:
            obs.script_log(obs.LOG_WARNING, "Highlight cache item rejected: " + str(error))
            continue
        with cache_lock:
            if destination in cache_pending or destination.is_file():
                continue
            cache_jobs.put_nowait((auth, path, destination))
            cache_pending.add(destination)
            queued += 1
    return queued


def cache_loop():
    while True:
        auth, path, destination = cache_jobs.get()
        try:
            download_cached_clip(auth, path, destination)
        except Exception as error:
            obs.script_log(obs.LOG_WARNING, "Highlight cache download failed: " + str(error))
        finally:
            with cache_lock:
                cache_pending.discard(destination)


def resolve_media(root, entry, lookup, scope=None, auth=None):
    mode = (scope or {}).get("cloudPlayback")
    if mode != "remote":
        candidate = local_clip(root, entry.get("path") or lookup.get(entry.get("id")))
        if candidate:
            return {"local_file": str(candidate), "is_local_file": True}
    cloud_path = str(entry.get("cloudPath") or "")
    if cloud_path and scope:
        try:
            validate_object_path(cloud_path, scope["namespace"], scope["matchId"])
            if mode == "sync" and BUCKET_PATTERN.fullmatch(str(scope.get("bucket") or "")):
                candidate = cached_clip_path(root, scope["bucket"], cloud_path)
                if candidate.is_file():
                    return {"local_file": str(candidate), "is_local_file": True}
            return {"input": signed_url(authorize_cloud(scope, auth), cloud_path), "is_local_file": False}
        except Exception as error:
            obs.script_log(obs.LOG_WARNING, "Cloud highlight skipped: " + str(error))
    return None


def set_source_settings(name, values):
    source = obs.obs_get_source_by_name(name)
    if not source:
        raise ValueError("Missing OBS source: " + name + ". Run Match Setup.")
    settings = obs.obs_data_create_from_json(json.dumps(values))
    try:
        obs.obs_source_update(source, settings)
    finally:
        obs.obs_data_release(settings)
        obs.obs_source_release(source)


def switch_scene(name):
    source = obs.obs_get_source_by_name(name)
    if not source:
        raise ValueError("Missing OBS scene: " + name)
    try:
        obs.obs_frontend_set_current_scene(source)
    finally:
        obs.obs_source_release(source)


def current_scene():
    source = obs.obs_frontend_get_current_scene()
    if not source:
        return ""
    try:
        return obs.obs_source_get_name(source)
    finally:
        obs.obs_source_release(source)


def media_state(source):
    getter = getattr(obs, "obs_source_media_get_state", None)
    return getter(source) if getter else None


def stop_highlight_media(clear_network_input=False):
    for name in (CLIP, INTRO):
        source = obs.obs_get_source_by_name(name)
        if source:
            try:
                obs.obs_source_media_stop(source)
            finally:
                obs.obs_source_release(source)
            if name == CLIP and clear_network_input:
                set_source_settings(CLIP, {"input": "", "log_changes": False})


def clear_intro():
    source = obs.obs_get_source_by_name(INTRO)
    if not source:
        return
    obs.obs_source_release(source)
    set_source_settings(INTRO, {"input": "", "is_local_file": False})


def finish_playback(control, return_live):
    global playback
    original = playback["control"]
    remote = playback.get("remote", False)
    playback = None
    stop_highlight_media(remote)
    clear_intro()
    if return_live:
        switch_scene(original["liveSceneName"])
    set_source_settings(STATS, {"text": ""})
    control.update(status="completed")


def load_highlight():
    entry = playback["entries"][playback["index"]]
    media = entry["media"]
    if entry.get("cloudPath"):
        media = resolve_media(playback["root"], entry, playback["lookup"], playback["control"])
        if not media:
            raise ValueError("Cloud highlight is not available on this OBS computer")
    remote = not media["is_local_file"]
    playback["remote"] = remote
    settings = {"local_file": "", "seekable": True} if remote else {"input": "", "seekable": False}
    set_source_settings(CLIP, dict(settings, **media, speed_percent=100, looping=False, log_changes=False,
                                   restart_on_activate=False, close_when_inactive=False))
    set_source_settings(STATS, {"text": entry.get("stats", "")})
    source = obs.obs_get_source_by_name(CLIP)
    try:
        obs.obs_source_media_restart(source)
        obs.obs_source_media_play_pause(source, True)
    finally:
        obs.obs_source_release(source)
    playback.update(started=False, loadedAt=time.monotonic())


def start_intro(intro):
    url = str(intro.get("url") or "")
    if url:
        if not url.startswith("https://"):
            raise ValueError("Franchise intro video must use https")
        set_source_settings(INTRO, {"input": url, "is_local_file": False, "speed_percent": 100, "looping": False,
                                    "restart_on_activate": False, "close_when_inactive": False})
        source = obs.obs_get_source_by_name(INTRO)
        try:
            obs.obs_source_media_restart(source)
        finally:
            obs.obs_source_release(source)
    playback.update(phase="intro", introUrl=url, introSeconds=max(0, int(intro.get("seconds") or 0)),
                    introStartedAt=time.monotonic())


def start_highlights(control):
    global playback
    if playback:
        raise ValueError("A highlight playlist is already playing")
    root = library_root(control.get("replayDirectory"), control["namespace"], control["matchId"], control.get("libraryDirectory"))
    lookup = {item["id"]: item.get("path") for item in read_manifest(root)}
    if control.get("cloudPlayback") == "sync" and any(entry.get("cloudPath") for entry in control.get("entries", [])):
        try:
            queue_cache(dict(control, items=control["entries"]))
        except (PermissionError, ValueError, OSError) as error:
            obs.script_log(obs.LOG_WARNING, "Highlight cache unavailable: " + str(error))
    entries = []
    for entry in control.get("entries", []):
        media = resolve_media(root, entry, lookup, control)
        if media:
            entries.append(dict(entry, media=media))
    if not entries:
        cloud_only = any(entry.get("cloudPath") for entry in control.get("entries", []))
        raise ValueError("No selected clips are stored on this OBS computer"
                         + (". Cloud copies need cloud storage authorization on this computer" if cloud_only and not cloud_status()["ready"]
                            else " or in Google Storage"))
    # Validate the return scene before leaving live.
    source = obs.obs_get_source_by_name(control["liveSceneName"])
    if not source:
        raise ValueError("Configured live scene does not exist")
    obs.obs_source_release(source)
    playback = {"root": root, "lookup": lookup, "entries": entries, "index": 0, "control": dict(control), "phase": "clips",
                "segment": max(0, int(control.get("segmentSeconds", 5))), "loop": bool(control.get("loop"))}
    intro = control.get("intro") or {}
    if intro.get("url") or intro.get("seconds"):
        start_intro(intro)
    else:
        load_highlight()
    switch_scene(control["sceneName"])


def advance_intro():
    elapsed = time.monotonic() - playback["introStartedAt"]
    if playback["introUrl"]:
        source = obs.obs_get_source_by_name(INTRO)
        if not source:
            raise ValueError("Franchise intro source was removed. Run Match Setup.")
        try:
            state = media_state(source)
        finally:
            obs.obs_source_release(source)
        done = (elapsed > 1 and state in (MEDIA_STATE_ENDED, MEDIA_STATE_ERROR)) or elapsed > 90
        if state == MEDIA_STATE_ERROR:
            obs.script_log(obs.LOG_WARNING, "Franchise intro video failed; continuing with highlights")
    else:
        done = elapsed >= playback["introSeconds"]
    if done:
        clear_intro()
        playback["phase"] = "clips"
        load_highlight()


def advance_highlights(control):
    if not playback:
        return
    original = playback["control"]
    if current_scene() != original["sceneName"]:
        finish_playback(control, False)
        return
    if playback.get("phase") == "intro":
        advance_intro()
        return
    source = obs.obs_get_source_by_name(CLIP)
    if not source:
        raise ValueError("Highlight media source was removed")
    try:
        if not playback["started"]:
            duration = obs.obs_source_media_get_duration(source)
            if duration <= 0:
                timeout = 30 if playback.get("remote") else 10
                if time.monotonic() - playback["loadedAt"] > timeout:
                    raise ValueError(f"Highlight media did not load within {timeout} seconds")
                return
            segment = playback.get("segment", 5) * 1000
            if segment <= 0 or duration <= segment:
                start, end = 0, duration
            else:
                start = (duration - segment) // 2
                end = start + segment
            obs.obs_source_media_set_time(source, start)
            obs.obs_source_media_play_pause(source, False)
            grace = 15 if playback.get("remote") else 3
            playback.update(started=True, end=end, startedAt=time.monotonic(), limit=(end - start) / 1000 + grace)
        elif obs.obs_source_media_get_time(source) >= playback["end"] or media_state(source) == MEDIA_STATE_ENDED:
            obs.obs_source_media_play_pause(source, True)
            playback["index"] += 1
            if playback["index"] >= len(playback["entries"]) and playback.get("loop"):
                playback["index"] = 0
            if playback["index"] < len(playback["entries"]):
                load_highlight()
            else:
                finish_playback(control, True)
        elif time.monotonic() - playback["startedAt"] > playback.get("limit", 8):
            raise ValueError("Highlight playback stalled before completing its segment")
    finally:
        obs.obs_source_release(source)


def read_control():
    source = obs.obs_get_source_by_name(CONTROL)
    if not source:
        return None
    settings = obs.obs_source_get_settings(source)
    try:
        return json.loads(obs.obs_data_get_string(settings, "text") or "{}")
    finally:
        obs.obs_data_release(settings)
        obs.obs_source_release(source)


def write_control(control):
    source = obs.obs_get_source_by_name(CONTROL)
    if not source:
        return
    control.pop("credentialRequest", None)
    # Helper-owned status for the dock: upload progress and whether this host can reach cloud storage.
    control["uploadLog"] = upload_log_snapshot()
    control["cloudUpload"] = cloud_status()
    control["highlightCloudPlayback"] = True
    control["highlightCredentialStore"] = True
    settings = obs.obs_data_create()
    try:
        obs.obs_data_set_string(settings, "text", json.dumps(control))
        obs.obs_source_update(source, settings)
    finally:
        obs.obs_data_release(settings)
        obs.obs_source_release(source)


def refresh_playlist(folder):
    global playlist_signature
    if not folder.is_dir():
        return
    files = sorted((path for path in folder.iterdir() if path.is_file() and path.suffix.lower() in MEDIA_EXTENSIONS), key=lambda path: path.name)
    signature = tuple(str(path) for path in files)
    if signature == playlist_signature:
        return
    source = obs.obs_get_source_by_name(PLAYLIST)
    if not source:
        return
    settings = obs.obs_data_create()
    playlist = obs.obs_data_array_create()
    try:
        for path in files:
            entry = obs.obs_data_create()
            obs.obs_data_set_string(entry, "value", str(path))
            obs.obs_data_array_push_back(playlist, entry)
            obs.obs_data_release(entry)
        obs.obs_data_set_array(settings, "playlist", playlist)
        obs.obs_data_set_bool(settings, "loop", False)
        obs.obs_data_set_bool(settings, "shuffle", False)
        obs.obs_source_update(source, settings)
        playlist_signature = signature
    finally:
        obs.obs_data_array_release(playlist)
        obs.obs_data_release(settings)
        obs.obs_source_release(source)


def copy_clip(saved_path, request_id):
    partial = None
    try:
        request_id = str(uuid.UUID(request_id))
        source = Path(saved_path).resolve(strict=True)
        if source.suffix.lower() not in MEDIA_EXTENSIONS:
            raise ValueError("Unsupported replay file format")
        folder = source.parent.parent / "Super Movements"
        folder.mkdir(parents=True, exist_ok=True)
        destination = folder / (source.stem + "-" + request_id + source.suffix)
        partial = destination.with_suffix(destination.suffix + ".partial")
        shutil.copy2(source, partial)
        os.replace(partial, destination)
        results.put({"requestId": request_id, "status": "saved", "savedPath": str(destination), "error": ""})
    except Exception as error:
        try:
            if partial:
                partial.unlink(missing_ok=True)
        except OSError:
            pass
        results.put({"requestId": request_id, "status": "error", "error": str(error)})


def frontend_event(event):
    if event != obs.OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED:
        return
    control = read_control()
    if not control or (not control.get("saveEnabled") and control.get("operation") != "capture") or control.get("status") != "armed":
        return
    if abs(time.time() * 1000 - control.get("armedAt", 0)) > 60000:
        return
    output = obs.obs_frontend_get_replay_buffer_output()
    if not output:
        return
    calldata = obs.calldata_create()
    try:
        obs.proc_handler_call(obs.obs_output_get_proc_handler(output), "get_last_replay", calldata)
        saved_path = obs.calldata_string(calldata, "path")
    finally:
        obs.calldata_destroy(calldata)
        obs.obs_output_release(output)
    if not saved_path:
        control.update(status="error", error="OBS did not provide the saved replay path")
        write_control(control)
        return
    control["status"] = "copying"
    write_control(control)
    if control.get("operation") == "capture":
        threading.Thread(target=copy_highlight, args=(saved_path, control["requestId"], dict(control)), daemon=True).start()
    else:
        threading.Thread(target=copy_clip, args=(saved_path, control["requestId"]), daemon=True).start()


def recover_playback(message):
    global playback
    original = playback["control"]
    remote = playback.get("remote", False)
    playback = None
    try:
        stop_highlight_media(remote)
        clear_intro()
        if current_scene() == original["sceneName"]:
            switch_scene(original["liveSceneName"])
        set_source_settings(STATS, {"text": ""})
    except Exception as error:
        obs.script_log(obs.LOG_WARNING, message + str(error))


def tick():
    global playback, last_heartbeat
    if not loaded:
        return
    control = None
    try:
        control = read_control()
        if control is None:
            return
        # Secrets are scrubbed from the OBS source on the first tick after the admin delivers them.
        credential_request = control.pop("credentialRequest", None)
        while not results.empty():
            result = results.get_nowait()
            if result["requestId"] == control.get("requestId"):
                control.update(result)
        if control.get("status") == "requested" and control.get("operation") in ("play", "sync", "retention", "cache", "credentials"):
            if abs(time.time() * 1000 - control.get("armedAt", 0)) > 60000:
                raise ValueError("Highlight request expired")
            if control["operation"] == "play":
                start_highlights(control)
                control.update(status="playing")
            elif control["operation"] == "retention":
                control.update(status="copying")
                threading.Thread(target=delete_cloud_objects, args=(dict(control),), daemon=True).start()
            elif control["operation"] == "credentials":
                handle_credentials(control, credential_request)
            elif control["operation"] == "cache":
                control.update(status="completed", queued=queue_cache(control))
            else:
                control.update(status="completed", queued=sync_uploads(control))
        advance_highlights(control)
        now = int(time.time() * 1000)
        if now - last_heartbeat >= 1000 or credential_request is not None or control.get("status") != read_control().get("status"):
            control["readyAt"] = now
            write_control(control)
            last_heartbeat = now
        if not playback and control.get("highlightsEnabled") and control.get("replayDirectory"):
            refresh_playlist(Path(control["replayDirectory"]).parent / "Super Movements")
    except Exception as error:
        if playback:
            recover_playback("Highlight recovery failed: ")
        if control is not None:
            control.update(status="error", error=str(error))
            write_control(control)
        obs.script_log(obs.LOG_WARNING, "Super Movements: " + str(error))


def script_defaults(settings):
    obs.obs_data_set_default_string(settings, "gcs_credentials", "")
    obs.obs_data_set_default_string(settings, "gcs_bucket", "")
    obs.obs_data_set_default_string(settings, "gcs_profile", "default")


def script_properties():
    props = obs.obs_properties_create()
    obs.obs_properties_add_path(props, "gcs_credentials", "Google Storage service-account key (JSON, optional)",
                                obs.OBS_PATH_FILE, "Service-account key (*.json)", None)
    obs.obs_properties_add_text(props, "gcs_bucket", "Google Storage bucket", obs.OBS_TEXT_DEFAULT)
    obs.obs_properties_add_text(props, "gcs_profile", "Google Storage credential profile", obs.OBS_TEXT_DEFAULT)
    return props


def script_update(settings):
    configure_cloud(obs.obs_data_get_string(settings, "gcs_credentials"), obs.obs_data_get_string(settings, "gcs_bucket"),
                    obs.obs_data_get_string(settings, "gcs_profile"))


def script_load(settings):
    global loaded, playlist_signature, upload_worker, cache_worker
    script_update(settings)
    loaded = True
    playlist_signature = None
    if not upload_worker or not upload_worker.is_alive():
        upload_worker = threading.Thread(target=upload_loop, daemon=True)
        upload_worker.start()
    if not cache_worker or not cache_worker.is_alive():
        cache_worker = threading.Thread(target=cache_loop, daemon=True)
        cache_worker.start()
    obs.obs_frontend_add_event_callback(frontend_event)
    obs.timer_add(tick, 100)


def script_unload():
    global loaded, playback
    loaded = False
    obs.timer_remove(tick)
    obs.obs_frontend_remove_event_callback(frontend_event)
    if playback:
        recover_playback("Highlight unload recovery failed: ")
    uploads.put(None)