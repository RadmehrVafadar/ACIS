"""Power off the studio VM after its ACIS attempt store has been idle."""

import argparse
import json
import os
import subprocess
import time
from pathlib import Path

TIMED_STATES = {"active", "preparing", "error"}
IDLE_LIMIT = 2 * 60 * 60


def idle_seconds(attempts, booted_at, now):
    last_activity = booted_at
    # iterdir raises if the store is missing or unreadable. Treating it as empty could stop a live VM.
    for folder in attempts.iterdir():
        if not folder.is_dir():
            continue
        try:
            with (folder / "state.json").open(encoding="utf-8") as file:
                state = json.load(file)
                last_activity = max(last_activity, os.fstat(file.fileno()).st_mtime)
        except FileNotFoundError:
            continue

        if state["status"] in TIMED_STATES and state.get("deadline") and not state.get("completionReason"):
            deadline = state["deadline"] / 1000
            if deadline > now:
                return None
            last_activity = max(last_activity, deadline)

    return max(0, now - last_activity)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="report the decision without shutting down")
    options = parser.parse_args()
    data_dir = Path(os.environ.get("ACIS_DATA_DIR", ""))
    if not data_dir.is_absolute():
        parser.error("ACIS_DATA_DIR must be an absolute path")
    uptime = float(Path("/proc/uptime").read_text(encoding="ascii").split()[0])
    now = time.time()
    elapsed = idle_seconds(data_dir / "attempts", now - uptime, now)
    if elapsed is None:
        if options.dry_run:
            print("An ACIS attempt is active.")
        return

    if options.dry_run:
        print(f"ACIS idle for {int(elapsed)} seconds (limit {IDLE_LIMIT} seconds).")
    elif elapsed >= IDLE_LIMIT:
        print(f"ACIS idle for {int(elapsed)} seconds, shutting down.", flush=True)
        subprocess.run(["/usr/sbin/shutdown", "-h", "now"], check=True)


if __name__ == "__main__":
    main()
