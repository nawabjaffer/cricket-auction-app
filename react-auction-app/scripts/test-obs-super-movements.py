import importlib.util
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

    def test_playlist_filters_innings_and_dismissals(self):
        entries = [
            {"id": "boundary", "innings": 1, "type": "four", "playerId": "p1"},
            {"id": "catch", "innings": 1, "type": "wicket", "playerId": "p2", "brilliantCatch": True},
            {"id": "runout", "innings": 1, "type": "wicket", "playerId": "p3"},
            {"id": "second", "innings": 2, "type": "six", "playerId": "p1"},
        ]
        def selected(kind, **extra):
            return [item["id"] for item in script.select_entries(entries, dict(kind=kind, innings=1, **extra))]
        self.assertEqual(selected("player", playerId="p1"), ["boundary"])
        self.assertEqual(selected("batting"), ["boundary", "catch", "runout"])
        self.assertEqual(selected("bowling"), ["catch", "runout"])
        self.assertEqual(selected("best_catches"), ["catch"])

    def test_playback_seeks_middle_five_seconds_and_returns_live(self):
        script.playback = {"entries": [{}], "index": 0, "started": False, "loadedAt": 0,
                           "control": {"sceneName": "Highlights", "liveSceneName": "Live"}}
        control = {"status": "playing"}
        fake_obs = types.SimpleNamespace(
            obs_get_source_by_name=Mock(return_value="source"),
            obs_source_media_get_duration=Mock(return_value=21000),
            obs_source_media_set_time=Mock(), obs_source_media_play_pause=Mock(),
            obs_source_media_get_time=Mock(return_value=13000), obs_source_release=Mock())
        with patch.object(script, "obs", fake_obs), patch.object(script, "current_scene", return_value="Highlights"), \
                patch.object(script, "switch_scene") as switch, patch.object(script, "set_source_settings"):
            script.advance_highlights(control)
            fake_obs.obs_source_media_set_time.assert_called_once_with("source", 8000)
            self.assertEqual(script.playback["end"], 13000)
            script.advance_highlights(control)
            switch.assert_called_once_with("Live")
            self.assertEqual(control["status"], "completed")
            self.assertIsNone(script.playback)

    def test_loaded_highlight_uses_normal_speed_and_stats(self):
        with tempfile.TemporaryDirectory() as root:
            clip = Path(root) / "clip.mkv"
            clip.write_bytes(b"clip")
            script.playback = {"root": Path(root).resolve(), "index": 0, "entries": [{"path": clip.name, "stats": "Sam 50 (30)"}]}
            fake_obs = types.SimpleNamespace(obs_get_source_by_name=Mock(return_value="source"),
                                            obs_source_media_restart=Mock(), obs_source_media_play_pause=Mock(),
                                            obs_source_release=Mock())
            with patch.object(script, "obs", fake_obs), patch.object(script, "set_source_settings") as settings:
                script.load_highlight()
                self.assertEqual(settings.call_args_list[0].args[1]["speed_percent"], 100)
                self.assertEqual(settings.call_args_list[1].args, (script.STATS, {"text": "Sam 50 (30)"}))
            script.playback = None

    def test_go_live_cancels_without_overriding_operator_scene(self):
        script.playback = {"control": {"sceneName": "Highlights", "liveSceneName": "Live"}}
        control = {"status": "playing"}
        with patch.object(script, "current_scene", return_value="Operator Scene"), \
                patch.object(script, "stop_highlight_media") as stop, \
                patch.object(script, "set_source_settings"), patch.object(script, "switch_scene") as switch:
            script.advance_highlights(control)
            stop.assert_called_once()
            switch.assert_not_called()
            self.assertIsNone(script.playback)
            self.assertEqual(control["status"], "completed")


if __name__ == "__main__":
    unittest.main()