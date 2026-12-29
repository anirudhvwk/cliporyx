"""Contract schema validation and Python <-> TypeScript parity tests."""

from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import jsonschema

from osc_contracts import (
    CaptionCue,
    ClipJobSpec,
    ClipRequest,
    EncodingSpec,
    JobProgressEvent,
    MediaProbeResult,
    VideoStreamInfo,
    default_classic_streamer_preset,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
SCHEMAS_DIR = REPO_ROOT / "packages" / "contracts" / "schemas"
TS_CONTRACTS_FILE = REPO_ROOT / "packages" / "contracts" / "typescript" / "index.ts"


def _load_schema(name: str) -> dict:
    return json.loads((SCHEMAS_DIR / name).read_text(encoding="utf-8"))


def test_all_json_schemas_are_valid_draft_2020_12() -> None:
    schema_files = sorted(SCHEMAS_DIR.glob("*.schema.json"))
    assert len(schema_files) >= 5
    for schema_file in schema_files:
        schema = json.loads(schema_file.read_text(encoding="utf-8"))
        jsonschema.Draft202012Validator.check_schema(schema)


def test_default_preset_matches_schema_and_typescript() -> None:
    preset = default_classic_streamer_preset()
    preset_json = preset.model_dump(mode="json", by_alias=True)

    preset_schema = _load_schema("creator-preset.schema.json")
    jsonschema.validate(instance=preset_json, schema=preset_schema)

    # Validate exact parity with TypeScript DEFAULT_CLASSIC_STREAMER_PRESET using Node 26 native TS.
    ts_url = TS_CONTRACTS_FILE.as_uri()
    script = (
        f"import {{ DEFAULT_CLASSIC_STREAMER_PRESET }} from '{ts_url}'; "
        "console.log(JSON.stringify(DEFAULT_CLASSIC_STREAMER_PRESET));"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=True,
    )
    ts_preset = json.loads(proc.stdout)
    assert ts_preset == preset_json

    # Also execute TypeScript runtime validation helper natively in Node 26.
    valid_spec = ClipJobSpec(
        job_id="ts-check",
        input_path="C:/streams/demo.mp4",
        output_path="C:/exports/demo.mp4",
        start_seconds=0.0,
        end_seconds=3.0,
        preset=preset,
        encoding=EncodingSpec(),
    ).model_dump(mode="json", by_alias=True)
    ts_val_script = (
        f"import {{ validateClipJobSpecShape }} from '{ts_url}'; "
        f"const ok = validateClipJobSpecShape({json.dumps(valid_spec)}); "
        "const badSpec = JSON.parse(JSON.stringify(" + json.dumps(valid_spec) + ")); "
        "badSpec.endSeconds = 0; "
        "const bad = validateClipJobSpecShape(badSpec); "
        "console.log(JSON.stringify({ ok, bad }));"
    )
    val_proc = subprocess.run(
        ["node", "--input-type=module", "-e", ts_val_script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=True,
    )
    val_res = json.loads(val_proc.stdout)
    assert val_res["ok"] == []
    assert any("endSeconds" in err for err in val_res["bad"])


def test_clip_job_spec_and_request_validate_against_schemas() -> None:
    preset_schema = _load_schema("creator-preset.schema.json")
    edit_plan_schema = _load_schema("edit-plan.schema.json")
    job_schema = _load_schema("clip-job-spec.schema.json")
    probe_schema = _load_schema("media-probe-result.schema.json")
    request_schema = _load_schema("clip-request.schema.json")
    progress_schema = _load_schema("job-progress-event.schema.json")

    registry = {
        "creator-preset.schema.json": preset_schema,
        preset_schema["$id"]: preset_schema,
        "edit-plan.schema.json": edit_plan_schema,
        edit_plan_schema["$id"]: edit_plan_schema,
    }

    class _LocalResolver:
        @staticmethod
        def validate(instance: dict, schema: dict) -> None:
            from referencing import Registry, Resource
            from referencing.jsonschema import DRAFT202012

            resources = [
                (k, Resource.from_contents(v, default_specification=DRAFT202012))
                for k, v in registry.items()
            ]
            reg = Registry().with_resources(resources)
            validator = jsonschema.Draft202012Validator(schema, registry=reg)
            validator.validate(instance)

    job = ClipJobSpec(
        job_id="job-001",
        input_path="C:/streams/sample.mp4",
        output_path="C:/exports/out.mp4",
        start_seconds=1.0,
        end_seconds=5.0,
        preset=default_classic_streamer_preset(),
        cue_time_base="clip",
        caption_cues=[CaptionCue(start_seconds=0.2, end_seconds=1.5, text="Clutch play")],
        encoding=EncodingSpec(),
    )
    _LocalResolver.validate(job.model_dump(mode="json", by_alias=True), job_schema)

    probe = MediaProbeResult(
        path="C:/streams/sample.mp4",
        format_name="mov,mp4,m4a,3gp,3g2,mj2",
        duration_seconds=10.0,
        size_bytes=1024000,
        bit_rate_bps=800000,
        has_video=True,
        has_audio=True,
        is_variable_frame_rate=False,
        video_streams=[
            VideoStreamInfo(
                index=0,
                codec_name="h264",
                width=1920,
                height=1080,
                pix_fmt="yuv420p",
                avg_fps=30.0,
                r_fps=30.0,
            )
        ],
        audio_streams=[],
    )
    jsonschema.validate(instance=probe.model_dump(mode="json", by_alias=True), schema=probe_schema)

    now = datetime.now(timezone.utc)
    req = ClipRequest(
        request_id="req-001",
        source_platform="twitch",
        source_ref="https://twitch.tv/videos/123",
        start_seconds=120.0,
        end_seconds=150.0,
        duration_seconds=30.0,
        creator_workspace_id="ws-alpha",
        preset_id="classic-streamer-9x16",
        status="READY_FOR_REVIEW",
        approval_status="PENDING",
        created_at=now,
        updated_at=now,
    )
    jsonschema.validate(instance=req.model_dump(mode="json", by_alias=True), schema=request_schema)

    evt = JobProgressEvent(
        job_id="job-001",
        stage="rendering",
        percent=55.5,
        message="Encoding vertical clip",
    )
    jsonschema.validate(instance=evt.model_dump(mode="json", by_alias=True), schema=progress_schema)
