import json
import hashlib
import os
import queue
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

import obspython as obs

CONTROL = "Cricket Super Movements Control"
PLAYLIST = "Cricket Match Highlights VLC"
MEDIA_EXTENSIONS = {".mp4", ".mkv", ".mov", ".flv", ".ts", ".webm"}
results = queue.Queue()
loaded = False
playlist_signature = None
playback = None
last_heartbeat = 0
CLIP = "Cricket Highlight Clip"
STATS = "Cricket Highlight Stats"


def script_description():
    return "Stores tagged player/innings highlights and plays their middle five seconds at normal speed with stats. Also supports Super Movements and VLC playlists. Enable the flags and run Cricket Match Setup in the app."


def safe_name(value):
    text = str(value)
    label = re.sub(r"[^A-Za-z0-9 _-]", "_", text).strip(" .")[:60] or "unknown"
    return label + "-" + hashlib.sha256(text.encode()).hexdigest()[:12]


def library_root(directory, namespace, match_id):
    if not directory or not namespace or not match_id:
        raise ValueError("Replay directory, tenant namespace and match are required")
    return Path(directory).resolve().parent / "Highlight Library" / safe_name(namespace) / safe_name(match_id)


def atomic_json(path, value):
    partial = path.with_suffix(".json.partial")
    partial.write_text(json.dumps(value), encoding="utf-8")
    os.replace(partial, path)


def copy_highlight(saved_path, request_id, control):
    partial = None
    try:
        uuid.UUID(request_id)
        event = control["capture"]
        source = Path(saved_path).resolve(strict=True)
        if source.suffix.lower() not in MEDIA_EXTENSIONS:
            raise ValueError("Unsupported replay format")
        directory = Path(control["replayDirectory"]).resolve()
        if source.parent != directory:
            raise ValueError("Saved replay is outside the configured replay directory")
        root = library_root(directory, control["namespace"], event["matchId"])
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
        for flag, name in (("brilliantCatch", "Best Catches"), ("brilliantFielding", "Best Fielding")):
            if event.get(flag):
                best = root / name
                best.mkdir(parents=True, exist_ok=True)
                tagged = best / destination.name
                if not tagged.exists():
                    os.link(destination, tagged)
        manifest = root / "manifest.json"
        entries = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else []
        entry = dict(event, path=str(destination.relative_to(root)))
        entries = [item for item in entries if item["id"] != event["id"]] + [entry]
        atomic_json(manifest, sorted(entries, key=lambda item: item["timestamp"]))
        results.put({"requestId": request_id, "status": "saved", "error": ""})
    except Exception as error:
        if partial:
            try:
                partial.unlink(missing_ok=True)
            except OSError as cleanup_error:
                obs.script_log(obs.LOG_WARNING, str(cleanup_error))
        results.put({"requestId": request_id, "status": "error", "error": str(error)})


def select_entries(entries, selection):
    kind = selection["kind"]
    if kind not in ("player", "batting", "bowling", "best_catches", "best_fielding"):
        raise ValueError("Unknown highlight playlist")
    if kind == "player" and not selection.get("playerId"):
        raise ValueError("Select a player")
    return [entry for entry in entries if entry["innings"] == selection["innings"] and (
        (kind == "player" and entry["playerId"] == selection["playerId"] and entry["type"] in ("four", "six"))
        or (kind == "batting" and entry["type"] in ("four", "six", "wicket"))
        or (kind == "bowling" and entry["type"] in ("wicket", "fielding"))
        or (kind == "best_catches" and entry.get("brilliantCatch"))
        or (kind == "best_fielding" and entry.get("brilliantFielding"))
    )]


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

def stop_highlight_media():
    source = obs.obs_get_source_by_name(CLIP)
    if source:
        try:
            obs.obs_source_media_stop(source)
        finally:
            obs.obs_source_release(source)


def load_highlight():
    entry = playback["entries"][playback["index"]]
    path = (playback["root"] / entry["path"]).resolve(strict=True)
    if not path.is_relative_to(playback["root"]) or path.suffix.lower() not in MEDIA_EXTENSIONS:
        raise ValueError("Invalid highlight media path")
    set_source_settings(CLIP, {"local_file": str(path), "is_local_file": True, "speed_percent": 100,
                               "loop": False, "restart_on_activate": False, "close_when_inactive": False})
    set_source_settings(STATS, {"text": entry.get("stats", "")})
    source = obs.obs_get_source_by_name(CLIP)
    try:
        obs.obs_source_media_restart(source)
        obs.obs_source_media_play_pause(source, True)
    finally:
        obs.obs_source_release(source)
    playback.update(started=False, loadedAt=time.monotonic())


def start_highlights(control):
    global playback
    if playback:
        raise ValueError("A highlight playlist is already playing")
    root = library_root(control["replayDirectory"], control["namespace"], control["matchId"])
    manifest = root / "manifest.json"
    if not manifest.exists():
        raise ValueError("No saved highlights for this match")
    allowed = set(control.get("allowedIds", []))
    entries = select_entries([entry for entry in json.loads(manifest.read_text(encoding="utf-8")) if entry["id"] in allowed], control["selection"])
    if not entries:
        raise ValueError("No saved clips match this player/innings selection")
    # Validate the return scene before leaving live.
    source = obs.obs_get_source_by_name(control["liveSceneName"])
    if not source:
        raise ValueError("Configured live scene does not exist")
    obs.obs_source_release(source)
    playback = {"root": root, "entries": entries, "index": 0, "control": dict(control)}
    load_highlight()
    switch_scene(control["sceneName"])


def advance_highlights(control):
    global playback
    if not playback:
        return
    original = playback["control"]
    if current_scene() != original["sceneName"]:
        stop_highlight_media()
        playback = None
        set_source_settings(STATS, {"text": ""})
        control.update(status="completed")
        return
    source = obs.obs_get_source_by_name(CLIP)
    if not source:
        raise ValueError("Highlight media source was removed")
    try:
        if not playback["started"]:
            duration = obs.obs_source_media_get_duration(source)
            if duration <= 0:
                if time.monotonic() - playback["loadedAt"] > 10:
                    raise ValueError("Highlight media did not load within 10 seconds")
                return
            if duration < 5000:
                raise ValueError("Highlight clip must contain at least five seconds")
            start = max(0, (duration - 5000) // 2)
            obs.obs_source_media_set_time(source, start)
            obs.obs_source_media_play_pause(source, False)
            playback.update(started=True, end=start + 5000, startedAt=time.monotonic())
        elif obs.obs_source_media_get_time(source) >= playback["end"]:
            obs.obs_source_media_play_pause(source, True)
            playback["index"] += 1
            if playback["index"] < len(playback["entries"]):
                load_highlight()
            else:
                switch_scene(original["liveSceneName"])
                set_source_settings(STATS, {"text": ""})
                playback = None
                control.update(status="completed")
        elif time.monotonic() - playback["startedAt"] > 8:
            raise ValueError("Highlight playback stalled before completing its five-second segment")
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


def tick():
    global playback, last_heartbeat
    if not loaded:
        return
    control = None
    try:
        control = read_control()
        if control is None:
            return
        while not results.empty():
            result = results.get_nowait()
            if result["requestId"] == control.get("requestId"):
                control.update(result)
        if control.get("status") == "requested" and control.get("operation") == "play":
            if abs(time.time() * 1000 - control.get("armedAt", 0)) > 60000:
                raise ValueError("Highlight playback request expired")
            start_highlights(control)
            control.update(status="playing")
        advance_highlights(control)
        now = int(time.time() * 1000)
        if now - last_heartbeat >= 1000 or control.get("status") != read_control().get("status"):
            control["readyAt"] = now
            write_control(control)
            last_heartbeat = now
        if not playback and control.get("highlightsEnabled") and control.get("replayDirectory"):
            refresh_playlist(Path(control["replayDirectory"]).parent / "Super Movements")
    except Exception as error:
        if playback:
            original = playback["control"]
            playback = None
            try:
                stop_highlight_media()
                if current_scene() == original["sceneName"]:
                    switch_scene(original["liveSceneName"])
                set_source_settings(STATS, {"text": ""})
            except Exception as recovery_error:
                obs.script_log(obs.LOG_WARNING, "Highlight recovery failed: " + str(recovery_error))
        if control is not None:
            control.update(status="error", error=str(error))
            write_control(control)
        obs.script_log(obs.LOG_WARNING, "Super Movements: " + str(error))


def script_load(settings):
    global loaded, playlist_signature
    loaded = True
    playlist_signature = None
    obs.obs_frontend_add_event_callback(frontend_event)
    obs.timer_add(tick, 100)


def script_unload():
    global loaded, playback
    loaded = False
    obs.timer_remove(tick)
    obs.obs_frontend_remove_event_callback(frontend_event)
    if playback:
        original = playback["control"]
        playback = None
        try:
            stop_highlight_media()
            if current_scene() == original["sceneName"]:
                switch_scene(original["liveSceneName"])
            set_source_settings(STATS, {"text": ""})
        except Exception as error:
            obs.script_log(obs.LOG_WARNING, "Highlight unload recovery failed: " + str(error))