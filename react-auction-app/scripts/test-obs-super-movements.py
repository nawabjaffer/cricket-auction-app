import importlib.util
import io
import queue
import sys
import tempfile
import types
import unittest
import uuid
from unittest.mock import patch, Mock
from pathlib import Path

sys.modules["obspython"] = types.ModuleType("obspython")
SCRIPT = Path(__file__).resolve().parents[1] / "public" / "assets" / "obs-super-movements.py"
spec = importlib.util.spec_from_file_location("obs_super_movements", SCRIPT)
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


class SuperMovementsTests(unittest.TestCase):
    def setUp(self):
        script.results = queue.Queue()

    def test_copy_is_exact_and_uses_sibling_folder(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / "Cricket Replays" / "replay.mkv"
            source.parent.mkdir()
            payload = bytes(range(256)) * 4096
            source.write_bytes(payload)
            script.copy_clip(str(source), str(uuid.uuid4()))
            result = script.results.get_nowait()
            self.assertEqual(result["status"], "saved")
            destination = Path(result["savedPath"])
            self.assertEqual(destination.parent, Path(root).resolve() / "Super Movements")
            self.assertEqual(destination.read_bytes(), payload)
            self.assertEqual(source.read_bytes(), payload)
            self.assertEqual(list(destination.parent.glob("*.partial")), [])

    def test_reports_missing_file(self):
        script.copy_clip("/missing/replay.mkv", str(uuid.uuid4()))
        self.assertEqual(script.results.get_nowait()["status"], "error")

    def test_rejects_request_id_path_traversal(self):
        script.copy_clip("/missing/replay.mkv", "../../outside")
        self.assertEqual(script.results.get_nowait()["status"], "error")

    def test_tagged_copy_is_exact_scoped_and_idempotent(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / "Cricket Replays" / "replay.mkv"
            source.parent.mkdir()
            source.write_bytes(b"normal-speed-original")
            control = {"replayDirectory": str(source.parent), "namespace": "tenants/a/scoring",
                       "capture": {"id": "delivery-1", "matchId": "match-1", "innings": 1,
                                   "type": "six", "playerId": "p1", "playerName": "../../Sam",
                                   "timestamp": 10, "stats": "Sam 50 (30)"}}
            for _ in range(2):
                script.copy_highlight(str(source), str(uuid.uuid4()), control)
                self.assertEqual(script.results.get_nowait()["status"], "saved")
            library = script.library_root(source.parent, control["namespace"], "match-1")
            manifest = script.json.loads((library / "manifest.json").read_text())
            self.assertEqual(len(manifest), 1)
            self.assertEqual((library / manifest[0]["path"]).read_bytes(), source.read_bytes())
            self.assertTrue((library / manifest[0]["path"]).resolve().is_relative_to(library))
            self.assertNotEqual(library, script.library_root(source.parent, "tenants/b/scoring", "match-1"))

    def fake_obs(self, **extra):
        values = dict(obs_get_source_by_name=Mock(return_value="source"), obs_source_release=Mock(),
                      obs_source_media_stop=Mock(), obs_source_media_restart=Mock(), obs_source_media_play_pause=Mock(),
                      obs_source_media_set_time=Mock(), script_log=Mock(), LOG_WARNING=2)
        values.update(extra)
        return types.SimpleNamespace(**values)

    def fake_auth(self, bucket="demo-bucket"):
        return types.SimpleNamespace(ready=True, bucket=bucket, error="", email="hms@demo.iam.gserviceaccount.com",
                                     token=Mock(return_value="host-token"), sign=Mock(return_value=b"\x01\xab"))

    def recording_opener(self, requests, fail=None):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def read(self): return b"{}"
        def opener(request, timeout, context):
            body = request.data.read() if hasattr(request.data, "read") else request.data
            requests.append((request.get_method(), request.full_url, body, dict(request.header_items())))
            if fail:
                raise fail(request)
            return Response()
        return opener

    def capture_job(self, root, local_enabled=False):
        source = Path(root) / "Cricket Replays" / "replay.mp4"
        source.parent.mkdir()
        source.write_bytes(b"catch")
        control = {"replayDirectory": str(source.parent), "namespace": "tenants/a/scoring",
                   "storage": {"local": {"enabled": local_enabled}, "cloud": {"bucket": "demo-bucket", "pathPrefix": "highlights/prod"}},
                   "capture": {"id": "c1", "matchId": "m1", "innings": 1, "type": "wicket", "playerId": "p1",
                               "playerName": "Sam", "timestamp": 1, "stats": "", "brilliantCatch": True}}
        script.uploads = queue.Queue()
        script.copy_highlight(str(source), str(uuid.uuid4()), control)
        self.assertEqual(script.results.get_nowait()["savedPath"].split("/")[0], "Wickets")
        return script.uploads.get_nowait()

    def test_resolve_media_prefers_library_file_then_signed_cloud_url(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root).resolve()
            (root / "clip.mp4").write_bytes(b"clip")
            scope = {"namespace": "tenants/a/scoring", "matchId": "m1", "bucket": "demo-bucket"}
            cloud_path = "highlights/tenants/a/scoring/m1/Players/b.mp4"
            auth = self.fake_auth()
            with patch.object(script, "obs", self.fake_obs()) as fake_obs:
                self.assertEqual(script.resolve_media(root, {"id": "a", "path": "clip.mp4", "cloudPath": cloud_path}, {}, scope, auth),
                                 {"local_file": str(root / "clip.mp4"), "is_local_file": True})
                self.assertTrue(script.resolve_media(root, {"id": "legacy"}, {"legacy": "clip.mp4"})["is_local_file"])
                media = script.resolve_media(root, {"id": "b", "path": "gone.mp4", "cloudPath": cloud_path}, {}, scope, auth)
                self.assertFalse(media["is_local_file"])
                self.assertTrue(media["input"].startswith("https://storage.googleapis.com/demo-bucket/" + cloud_path + "?"))
                self.assertIn("X-Goog-Signature=01ab", media["input"])
                self.assertIsNone(script.resolve_media(root, {"id": "c", "path": "../../etc/passwd",
                                                              "cloudPath": "highlights/tenants/b/scoring/m1/x.mp4"}, {}, scope, auth))
                self.assertIsNone(script.resolve_media(root, {"id": "d", "cloudPath": cloud_path}, {}, scope, None))
                self.assertIsNone(script.resolve_media(root, {"id": "e", "cloudPath": cloud_path}, {},
                                                       dict(scope, bucket="other-bucket"), auth))
                self.assertEqual(fake_obs.script_log.call_count, 3)

    def test_library_root_override_is_tenant_and_match_scoped(self):
        with tempfile.TemporaryDirectory() as root:
            library = script.library_root("/unused", "tenants/a/scoring", "m1", root)
            self.assertTrue(library.is_relative_to(Path(root).resolve()))
            self.assertNotEqual(library, script.library_root("/unused", "tenants/a/scoring", "m2", root))

    def test_cache_queues_once_and_remote_playback_ignores_the_download(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(script, "cache_jobs", queue.Queue(maxsize=100)), patch.object(script, "cache_pending", set()):
            auth = self.fake_auth()
            scope = {"namespace": "tenants/a/scoring", "matchId": "m1", "bucket": auth.bucket, "libraryDirectory": directory}
            object_path = "highlights/tenants/a/scoring/m1/Players/c1.mp4"
            entry = {"id": "c1", "cloudPath": object_path, "path": "Players/c1.mp4"}
            control = dict(scope, items=[entry])
            with self.assertRaisesRegex(ValueError, "Unsupported.*endpoint"):
                script.queue_cache(dict(control, endpoint="https://other.example"), auth)
            with self.assertRaisesRegex(PermissionError, "Credential profile"):
                script.queue_cache(dict(control, credentialProfile="other"), auth)
            self.assertEqual(script.queue_cache(control, auth), 1)
            self.assertEqual(script.queue_cache(control, auth), 0)
            _, path, destination = script.cache_jobs.get_nowait()
            self.assertEqual(path, object_path)
            root = script.library_root(None, scope["namespace"], scope["matchId"], directory)
            self.assertTrue(destination.is_relative_to(root / "Cloud Cache"))
            self.assertFalse(script.resolve_media(root, entry, {}, dict(scope, cloudPlayback="sync"), auth)["is_local_file"])

            class Response(io.BytesIO):
                headers = {"Content-Length": "7"}

            response = Response(b"content")
            original_read = response.read
            response.read = Mock(side_effect=original_read)
            with patch.object(script, "DOWNLOAD_CHUNK_BYTES", 3):
                script.download_cached_clip(auth, object_path, destination, Mock(return_value=response))
            self.assertEqual([call.args[0] for call in response.read.call_args_list], [3, 3, 1])
            self.assertEqual(destination.read_bytes(), b"content")
            self.assertEqual(script.resolve_media(root, entry, {}, dict(scope, cloudPlayback="sync"), auth)["local_file"], str(destination))

            local = root / entry["path"]
            local.parent.mkdir()
            local.write_bytes(b"original")
            remote = script.resolve_media(root, entry, {}, dict(scope, cloudPlayback="remote"), auth)
            self.assertFalse(remote["is_local_file"])
            self.assertIn("X-Goog-Signature=", remote["input"])
            self.assertIsNone(script.resolve_media(root, {"id": "local", "path": entry["path"]}, {}, dict(scope, cloudPlayback="remote"), auth))

    def test_truncated_download_never_becomes_a_playable_cache_file(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory) / "cached.mp4"
            response = io.BytesIO(b"short")
            response.headers = {"Content-Length": "20"}
            with self.assertRaisesRegex(ValueError, "incomplete"):
                script.download_cached_clip(self.fake_auth(), "highlights/t/m/clip.mp4", destination, Mock(return_value=response))
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_cloud_path_is_confined_to_highlights_archive_for_the_match(self):
        valid = script.cloud_object_path("highlights/prod", "tenants/a/scoring", "m1", "Players/Sam-p1", "c1.mp4")
        self.assertEqual(valid, "highlights/prod/tenants/a/scoring/m1/Players/Sam-p1/c1.mp4")
        for prefix, namespace, match in (("public", "tenants/a/scoring", "m1"), ("highlights/..", "tenants/a/scoring", "m1"),
                                         ("highlights", "tenants/a/scoring", "m1?x"), ("", "tenants/a/scoring", "m1")):
            with self.assertRaises(ValueError):
                script.cloud_object_path(prefix, namespace, match, "Players", "c1.mp4")
        with self.assertRaises(ValueError):
            script.validate_object_path(valid, "tenants/b/scoring", "m1")

    def test_cloud_status_and_missing_credentials_are_reported(self):
        with patch.object(script, "cloud_auth", None):
            self.assertEqual(script.cloud_status(), {"ready": False, "bucket": "", "error": script.NOT_CONFIGURED})
        with patch.object(script, "cloud_auth", script.GoogleStorageAuth("/no/such/key.json", "demo-bucket", "truck")):
            self.assertEqual({key: script.cloud_status()[key] for key in ("provider", "endpoint", "source", "profile")},
                             {"provider": "google-service-account", "endpoint": script.GCS_API, "source": "script", "profile": "truck"})
        missing = script.GoogleStorageAuth("/no/such/key.json", "demo-bucket")
        self.assertFalse(missing.ready)
        self.assertIn("not found", missing.error)
        self.assertEqual(script.GoogleStorageAuth("", "demo-bucket").error, script.NOT_CONFIGURED)
        self.assertIn("Invalid", script.GoogleStorageAuth("/k.json", "Bad_Bucket!").error)
        with self.assertRaisesRegex(PermissionError, "Bucket mismatch"):
            script.require_cloud("other-bucket", self.fake_auth())

    def test_signed_url_uses_v4_canonical_request(self):
        auth = self.fake_auth()
        url = script.signed_url(auth, "highlights/t/m1/Best Catches/c 1.mp4", 600, script.datetime(2025, 1, 2, 3, 4, 5, tzinfo=script.timezone.utc))
        self.assertTrue(url.startswith("https://storage.googleapis.com/demo-bucket/highlights/t/m1/Best%20Catches/c%201.mp4?X-Goog-Algorithm=GOOG4-RSA-SHA256"))
        self.assertIn("X-Goog-Credential=hms%40demo.iam.gserviceaccount.com%2F20250102%2Fauto%2Fstorage%2Fgoog4_request", url)
        self.assertIn("&X-Goog-Date=20250102T030405Z&X-Goog-Expires=600&X-Goog-SignedHeaders=host&X-Goog-Signature=01ab", url)
        signed = auth.sign.call_args.args[0].decode().split("\n")
        self.assertEqual(signed[:3], ["GOOG4-RSA-SHA256", "20250102T030405Z", "20250102/auto/storage/goog4_request"])

    def test_upload_is_refused_without_host_credentials_and_keeps_clip(self):
        script.upload_log.clear()
        with tempfile.TemporaryDirectory() as root:
            job = self.capture_job(root)
            self.assertEqual(script.upload_log_snapshot()[-1]["cloud"]["status"], "queued")
            requests = []
            with patch.object(script, "obs", self.fake_obs()), patch.object(script, "cloud_auth", None):
                event = script.upload_asset(job, self.recording_opener(requests))
            self.assertEqual(event["cloud"], {"status": "error", "error": script.NOT_CONFIGURED, "updatedAt": event["cloud"]["updatedAt"]})
            self.assertEqual(requests, [])
            self.assertTrue(Path(job["path"]).exists())
            self.assertTrue(all(Path(link).exists() for link in job["links"]))

    def test_authorized_upload_uses_bearer_token_then_deletes_host_copies(self):
        script.upload_log.clear()
        with tempfile.TemporaryDirectory() as root:
            job = self.capture_job(root)
            self.assertTrue(job["deleteLocal"])
            self.assertEqual(len(job["links"]), 1)
            requests = []
            with patch.object(script, "obs", self.fake_obs()):
                event = script.upload_asset(job, self.recording_opener(requests), self.fake_auth())
            expected = "highlights/prod/tenants/a/scoring/m1/Wickets/" + Path(job["path"]).name
            self.assertEqual(event["cloud"]["status"], "uploaded")
            self.assertEqual(event["cloud"]["path"], expected)
            self.assertEqual(event["local"]["status"], "deleted")
            self.assertNotIn("url", event["cloud"])
            [(method, url, body, headers)] = requests
            self.assertEqual(method, "POST")
            self.assertEqual(url, "https://storage.googleapis.com/upload/storage/v1/b/demo-bucket/o?uploadType=media&name="
                             + script.quote(expected, safe=""))
            self.assertEqual(headers["Authorization"], "Bearer host-token")
            self.assertEqual(body, b"catch")
            self.assertFalse(Path(job["path"]).exists())
            self.assertFalse(any(Path(link).exists() for link in job["links"]))
            log = script.upload_log_snapshot()
            self.assertEqual(len(log), 1)
            self.assertEqual(log[0]["captureId"], "c1")
            self.assertGreater(log[0]["seq"], 0)

    def test_rejected_upload_reports_error_without_retrying_or_deleting(self):
        with tempfile.TemporaryDirectory() as root:
            job = self.capture_job(root)
            requests = []
            forbidden = lambda request: script.HTTPError(request.full_url, 403, "Forbidden", {}, None)
            with patch.object(script, "obs", self.fake_obs()):
                event = script.upload_asset(job, self.recording_opener(requests, forbidden), self.fake_auth())
            self.assertEqual(event["cloud"]["status"], "error")
            self.assertIn("403", event["cloud"]["error"])
            self.assertTrue(event["cloud"]["path"].startswith("highlights/prod/"))
            self.assertEqual(len(requests), 1)
            self.assertTrue(Path(job["path"]).exists())

    def test_retention_deletes_scoped_objects_and_reports_failures(self):
        script.upload_log.clear()
        requests = []
        def fail(request):
            if request.full_url.endswith("gone.mp4"):
                return script.HTTPError(request.full_url, 404, "Not Found", {}, None)
            if request.full_url.endswith("locked.mp4"):
                return script.HTTPError(request.full_url, 403, "Forbidden", {}, None)
            return None
        def opener(request, timeout, context):
            requests.append((request.get_method(), request.full_url))
            error = fail(request)
            if error:
                raise error
            return self.recording_opener([])(request, timeout, context)
        prefix = "highlights/tenants/a/scoring/m1/Players/"
        script.delete_cloud_objects({"requestId": "r1", "namespace": "tenants/a/scoring", "matchId": "m1", "bucket": "demo-bucket",
                                     "objects": [{"id": "a", "path": prefix + "a.mp4"}, {"id": "gone", "path": prefix + "gone.mp4"},
                                                 {"id": "locked", "path": prefix + "locked.mp4"},
                                                 {"id": "foreign", "path": "highlights/tenants/b/scoring/m1/x.mp4"}]},
                                    opener, self.fake_auth())
        result = script.results.get_nowait()
        self.assertEqual(result["deleted"], ["a", "gone"])
        self.assertEqual([item["id"] for item in result["failed"]], ["locked", "foreign"])
        self.assertEqual(len(requests), 3)
        self.assertTrue(all(method == "DELETE" for method, _ in requests))
        self.assertEqual([event["cloud"]["status"] for event in script.upload_log_snapshot()], ["expired", "expired"])

    def test_sync_refuses_without_credentials_then_requeues_known_clips(self):
        script.upload_log.clear()
        with tempfile.TemporaryDirectory() as root:
            library = script.library_root(None, "tenants/a/scoring", "m1", root)
            (library / "Players").mkdir(parents=True)
            (library / "Players" / "c1.mp4").write_bytes(b"x")
            script.atomic_json(library / "manifest.json", [{"id": "c1", "path": "Players/c1.mp4", "timestamp": 1}])
            control = {"namespace": "tenants/a/scoring", "matchId": "m1", "libraryDirectory": root, "bucket": "demo-bucket",
                       "pathPrefix": "highlights", "items": [{"id": "c1"}, {"id": "missing"}]}
            script.uploads = queue.Queue()
            with patch.object(script, "cloud_auth", None), self.assertRaises(PermissionError):
                script.sync_uploads(control)
            self.assertTrue(script.uploads.empty())
            with patch.object(script, "cloud_auth", self.fake_auth()):
                self.assertEqual(script.sync_uploads(control), 1)
            job = script.uploads.get_nowait()
            self.assertEqual((job["category"], job["cloud"]), ("Players", {"bucket": "demo-bucket", "pathPrefix": "highlights"}))
            statuses = {event["captureId"]: event["cloud"]["status"] for event in script.upload_log_snapshot()}
            self.assertEqual(statuses, {"c1": "queued", "missing": "error"})

    NOW = script.datetime(2025, 1, 2, 3, 4, 5, tzinfo=script.timezone.utc)
    SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"

    def hmac_auth(self, endpoint="https://minio.local:9000/base", region="us-east-1"):
        return script.HmacStorageAuth("AKIAEXAMPLE123", self.SECRET, "demo-bucket", "truck", endpoint, region)

    def test_endpoint_must_be_plain_https(self):
        self.assertEqual(script.normalize_endpoint(" https://S3.Example.com:443/base/ "), "https://s3.example.com/base")
        self.assertEqual(script.normalize_endpoint(""), script.GCS_API)
        self.assertEqual(script.normalize_endpoint("https://minio.local:9000"), "https://minio.local:9000")
        for endpoint in ("http://plain.example", "https://user:key@host.example", "https://host.example/?token=1",
                         "https://host.example/#x", "https://host.example:99999", "https://host.example/a b", "file:///etc"):
            with self.assertRaises(ValueError, msg=endpoint):
                script.normalize_endpoint(endpoint)

    def test_hmac_signatures_match_botocore_vectors(self):
        # Vectors cross-checked against botocore S3SigV4Auth / S3SigV4QueryAuth (path-style, UNSIGNED-PAYLOAD).
        auth = self.hmac_auth()
        url, headers = script.sigv4_request(auth, "PUT", "highlights/t/m1/Best Catches/c 1.mp4", self.NOW)
        self.assertEqual(url, "https://minio.local:9000/base/demo-bucket/highlights/t/m1/Best%20Catches/c%201.mp4")
        self.assertEqual(headers["Authorization"], "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123/20250102/us-east-1/s3/aws4_request, "
                         "SignedHeaders=host;x-amz-content-sha256;x-amz-date, "
                         "Signature=9f8a23a2fd94938f2132cb129ce30aadeff2e7689c6ceec376203b2ceeeff2de")
        self.assertEqual((headers["x-amz-date"], headers["x-amz-content-sha256"]), ("20250102T030405Z", "UNSIGNED-PAYLOAD"))
        presigned = script.signed_url(auth, "highlights/t/m1/Best Catches/c 1.mp4", 600, self.NOW)
        self.assertTrue(presigned.startswith(url + "?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE123%2F20250102"))
        self.assertTrue(presigned.endswith("&X-Amz-Signature=c36d9b256aefc759998a065a1219fd089fc9044262ea43a79535a9188bc98e9c"))
        self.assertNotIn(self.SECRET, presigned + str(headers))

    def test_hmac_upload_and_delete_use_the_configured_endpoint(self):
        with tempfile.TemporaryDirectory() as root:
            job = self.capture_job(root)
            job["cloud"].update(endpoint="https://minio.local:9000/base", provider="hmac", credentialProfile="truck")
            requests = []
            with patch.object(script, "obs", self.fake_obs()):
                event = script.upload_asset(job, self.recording_opener(requests), self.hmac_auth())
                self.assertEqual(event["cloud"]["status"], "uploaded")
                [(method, url, body, headers)] = requests
                self.assertEqual((method, body), ("PUT", b"catch"))
                self.assertTrue(url.startswith("https://minio.local:9000/base/demo-bucket/highlights/prod/"))
                self.assertTrue(headers["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123/"))
                mismatch = script.upload_asset(dict(job, cloud=dict(job["cloud"], provider="google-service-account")), None, self.hmac_auth())
                self.assertIn("Credential type mismatch", mismatch["cloud"]["error"])
            requests.clear()
            script.delete_cloud_objects({"requestId": "r", "namespace": "tenants/a/scoring", "matchId": "m1", "bucket": "demo-bucket",
                                         "endpoint": "https://minio.local:9000/base", "credentialProfile": "truck",
                                         "objects": [{"id": "a", "path": "highlights/tenants/a/scoring/m1/Players/a.mp4"}]},
                                        self.recording_opener(requests), self.hmac_auth())
            self.assertEqual(script.results.get_nowait()["deleted"], ["a"])
            self.assertEqual(requests[0][:2], ("DELETE", "https://minio.local:9000/base/demo-bucket/highlights/tenants/a/scoring/m1/Players/a.mp4"))

    def test_google_service_account_uses_custom_endpoint(self):
        auth = self.fake_auth()
        auth.endpoint = "https://private.googleapis.com"
        url = script.signed_url(auth, "highlights/t/m1/c.mp4", 600, self.NOW)
        self.assertTrue(url.startswith("https://private.googleapis.com/demo-bucket/highlights/t/m1/c.mp4?X-Goog-Algorithm="))
        default = self.fake_auth()
        script.signed_url(default, "highlights/t/m1/c.mp4", 600, self.NOW)
        self.assertNotEqual(auth.sign.call_args.args[0], default.sign.call_args.args[0])
        requests = []
        script.cloud_delete(auth, "highlights/t/m1/c.mp4", self.recording_opener(requests))
        self.assertEqual(requests[0][1], "https://private.googleapis.com/storage/v1/b/demo-bucket/o/highlights%2Ft%2Fm1%2Fc.mp4")

    def test_admin_credentials_are_stored_owner_only_and_reported_without_secrets(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(script.os.environ, {"CRICKET_HMS_CREDENTIAL_DIR": directory}), \
                patch.object(script, "cloud_auth", None), patch.object(script, "script_cloud", ("", "", "default")), \
                patch.object(script, "obs", self.fake_obs()):
            with self.assertRaisesRegex(ValueError, "service_account"):
                script.store_credentials({"provider": "google-service-account", "bucket": "demo-bucket", "serviceAccount": "{}"})
            with self.assertRaisesRegex(ValueError, "https"):
                script.store_credentials({"provider": "hmac", "bucket": "demo-bucket", "endpoint": "http://x", "accessKeyId": "AKIAEXAMPLE123",
                                          "secretAccessKey": self.SECRET})
            self.assertEqual(list(Path(directory).iterdir()), [])
            status = script.store_credentials({"provider": "hmac", "profile": "truck", "bucket": "demo-bucket", "region": "us-east-1",
                                               "endpoint": "https://minio.local:9000/base/", "accessKeyId": "AKIAEXAMPLE123",
                                               "secretAccessKey": self.SECRET, "ignored": "x"})
            self.assertEqual({key: status[key] for key in ("ready", "provider", "endpoint", "profile", "identity", "source")},
                             {"ready": True, "provider": "hmac", "endpoint": "https://minio.local:9000/base", "profile": "truck",
                              "identity": "AKIA...E123", "source": "admin"})
            self.assertEqual(len(status["fingerprint"]), 16)
            self.assertNotIn(self.SECRET, script.json.dumps(status))
            stored = Path(directory) / "truck.json"
            if script.os.name != "nt":
                self.assertEqual(stored.stat().st_mode & 0o777, 0o600)
                self.assertEqual(Path(directory).stat().st_mode & 0o777, 0o700)
            self.assertNotIn("ignored", script.json.loads(stored.read_text()))
            script.configure_cloud("/script/key.json", "script-bucket", "default")
            self.assertEqual((script.cloud_auth.provider, script.cloud_auth.bucket), ("hmac", "demo-bucket"))
            status = script.remove_credentials("truck")
            self.assertFalse(stored.exists())
            self.assertEqual((status["bucket"], status["source"]), ("script-bucket", "script"))
            self.assertIsNone(script.load_stored_credentials())
            with self.assertRaises(ValueError):
                script.remove_credentials("../escape")

    def test_tick_scrubs_credential_request_from_the_obs_source(self):
        state = {"text": ""}
        def settings_text(_settings, _key):
            return state["text"]
        def set_text(settings, _key, value):
            settings["text"] = value
        def update(_source, settings):
            state["text"] = settings["text"]
        fake = self.fake_obs(obs_source_get_settings=Mock(return_value={}), obs_data_get_string=settings_text,
                             obs_data_release=Mock(), obs_data_create=lambda: {}, obs_data_set_string=set_text, obs_source_update=update)
        request = {"provider": "hmac", "profile": "truck", "bucket": "demo-bucket", "endpoint": "https://minio.local:9000",
                   "region": "auto", "accessKeyId": "AKIAEXAMPLE123", "secretAccessKey": self.SECRET}
        with tempfile.TemporaryDirectory() as directory, patch.dict(script.os.environ, {"CRICKET_HMS_CREDENTIAL_DIR": directory}), \
                patch.object(script, "cloud_auth", None), patch.object(script, "obs", fake), patch.object(script, "loaded", True), \
                patch.object(script, "playback", None):
            for operation, credential_request, expected in (("credentials", {"action": "store", **request}, "completed"),
                                                             ("credentials", dict(request, bucket="Bad_Bucket!"), "error")):
                state["text"] = script.json.dumps({"operation": operation, "status": "requested", "requestId": "r1",
                                                   "armedAt": script.time.time() * 1000, "credentialRequest": credential_request})
                script.tick()
                control = script.json.loads(state["text"])
                self.assertEqual(control["status"], expected, control.get("error"))
                self.assertNotIn("credentialRequest", control)
                self.assertNotIn(self.SECRET, state["text"])
                self.assertTrue(control["highlightCredentialStore"])
            self.assertEqual(control["cloudUpload"]["provider"], "hmac")

    def test_playback_seeks_middle_five_seconds_and_returns_live(self):
        script.playback = {"entries": [{}], "index": 0, "started": False, "loadedAt": 0, "segment": 5,
                           "control": {"sceneName": "Highlights", "liveSceneName": "Live"}}
        control = {"status": "playing"}
        fake_obs = self.fake_obs(obs_source_media_get_duration=Mock(return_value=21000),
                                 obs_source_media_get_time=Mock(return_value=13000))
        with patch.object(script, "obs", fake_obs), patch.object(script, "current_scene", return_value="Highlights"), \
                patch.object(script, "switch_scene") as switch, patch.object(script, "set_source_settings"):
            script.advance_highlights(control)
            fake_obs.obs_source_media_set_time.assert_called_once_with("source", 8000)
            self.assertEqual(script.playback["end"], 13000)
            script.advance_highlights(control)
            switch.assert_called_once_with("Live")
            self.assertEqual(control["status"], "completed")
            self.assertIsNone(script.playback)

    def test_full_clip_segment_and_looping_package(self):
        script.playback = {"entries": [{"media": {"local_file": "/clip.mp4", "is_local_file": True}}], "index": 0,
                           "started": False, "loadedAt": 0, "segment": 0, "loop": True,
                           "control": {"sceneName": "Rain", "liveSceneName": "Live"}}
        fake_obs = self.fake_obs(obs_source_media_get_duration=Mock(return_value=12000),
                                 obs_source_media_get_time=Mock(return_value=12000))
        with patch.object(script, "obs", fake_obs), patch.object(script, "current_scene", return_value="Rain"), \
                patch.object(script, "switch_scene") as switch, patch.object(script, "set_source_settings"):
            script.advance_highlights({})
            fake_obs.obs_source_media_set_time.assert_called_once_with("source", 0)
            script.advance_highlights({})
            switch.assert_not_called()
            self.assertEqual(script.playback["index"], 0)
            self.assertFalse(script.playback["started"])
        script.playback = None

    def test_animated_intro_waits_before_first_clip(self):
        script.playback = {"entries": [{"media": {"local_file": "/x.mp4", "is_local_file": True}, "stats": ""}], "index": 0,
                           "control": {"sceneName": "Rain", "liveSceneName": "Live"}}
        with patch.object(script, "obs", self.fake_obs()), patch.object(script, "current_scene", return_value="Rain"), \
                patch.object(script, "set_source_settings"), patch.object(script.time, "monotonic", side_effect=[100, 103, 107, 107]):
            script.start_intro({"seconds": 6})
            script.advance_highlights({})
            self.assertEqual(script.playback["phase"], "intro")
            script.advance_highlights({})
            self.assertEqual(script.playback["phase"], "clips")
        script.playback = None
        with self.assertRaises(ValueError):
            script.playback = {"control": {}}
            script.start_intro({"url": "http://insecure/intro.mp4"})
        script.playback = None

    def test_loaded_highlight_uses_normal_speed_and_stats(self):
        script.playback = {"index": 0, "entries": [{"media": {"local_file": "/clip.mkv", "is_local_file": True}, "stats": "Sam 50 (30)"}]}
        with patch.object(script, "obs", self.fake_obs()), patch.object(script, "set_source_settings") as settings:
            script.load_highlight()
            self.assertEqual(settings.call_args_list[0].args[1]["speed_percent"], 100)
            self.assertEqual(settings.call_args_list[0].args[1]["local_file"], "/clip.mkv")
            self.assertEqual(settings.call_args_list[1].args, (script.STATS, {"text": "Sam 50 (30)"}))
        script.playback = None

    def test_remote_media_enables_obs_seeking_and_clears_url_when_finished(self):
        script.playback = {"index": 0, "entries": [{"media": {"input": "https://signed.example/clip.mp4", "is_local_file": False}}],
                           "control": {"liveSceneName": "Live"}}
        with patch.object(script, "obs", self.fake_obs()), patch.object(script, "set_source_settings") as settings:
            script.load_highlight()
            self.assertTrue(settings.call_args_list[0].args[1]["seekable"])
            self.assertFalse(settings.call_args_list[0].args[1]["log_changes"])
            script.finish_playback({}, False)
            self.assertIn(unittest.mock.call(script.CLIP, {"input": "", "log_changes": False}), settings.call_args_list)

    def test_go_live_cancels_without_overriding_operator_scene(self):
        script.playback = {"control": {"sceneName": "Highlights", "liveSceneName": "Live"}}
        control = {"status": "playing"}
        with patch.object(script, "current_scene", return_value="Operator Scene"), \
                patch.object(script, "stop_highlight_media") as stop, patch.object(script, "clear_intro"), \
                patch.object(script, "set_source_settings"), patch.object(script, "switch_scene") as switch:
            script.advance_highlights(control)
            stop.assert_called_once()
            switch.assert_not_called()
            self.assertIsNone(script.playback)
            self.assertEqual(control["status"], "completed")

if __name__ == "__main__":
    unittest.main()