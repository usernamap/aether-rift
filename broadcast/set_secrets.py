#!/usr/bin/env python3
"""Zero-echo, 0600-hardened credential wizard for AETHER RIFT v2.0 Broadcast Studio.

Reads secrets interactively via getpass (never echoed, never stored in zsh history,
never passed in process argv) and writes atomically to ~/.config/aether-rift/stream.env
with strict POSIX 0600 permissions.
"""

import getpass
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ENV_DIR = Path.home() / ".config" / "aether-rift"
ENV_PATH = ENV_DIR / "stream.env"
RTMP_KEY_RE = re.compile(r"^[A-Za-z0-9_.-]+$")

FIELDS = [
    ("YOUTUBE_STREAM_KEY", "YouTube RTMP Stream Key (YouTube Studio -> Go Live)", True, "rtmp"),
    ("TWITCH_STREAM_KEY", "Twitch Primary Stream Key (Dashboard -> Settings -> Stream)", True, "rtmp"),
    ("YOUTUBE_CLIENT_ID", "YouTube OAuth Client ID (optional, for Live Chat votes)", False, "plain"),
    ("YOUTUBE_CLIENT_SECRET", "YouTube OAuth Client Secret (optional, for Live Chat votes)", True, "plain"),
    ("TWITCH_BOT_USERNAME", "Twitch Bot/Channel Username (optional, lowercase)", False, "twitch_user"),
    ("TWITCH_OAUTH_TOKEN", "Twitch Chat OAuth Token (optional, oauth:...)", True, "twitch_oauth"),
    ("TWITCH_CHANNEL", "Twitch Channel Name to join (optional, lowercase, no #)", False, "twitch_user"),
]


def load_existing(path: Path) -> dict[str, str]:
    data: dict[str, str] = {}
    if not path.is_file():
        return data
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        data[k] = v
    return data


def sanitize_value(kind: str, raw: str) -> str:
    val = raw.strip().replace("\r", "").replace("\n", "")
    if not val:
        return ""
    if kind == "rtmp":
        if not RTMP_KEY_RE.match(val):
            raise ValueError("RTMP stream key may only contain letters, digits, '_', '.', and '-'.")
        return val
    if kind == "twitch_user":
        return val.lstrip("#@").strip().lower()
    if kind == "twitch_oauth":
        clean = re.sub(r"\s+", "", val)
        return clean if clean.startswith("oauth:") else f"oauth:{clean}"
    return val


def write_env_atomic(path: Path, values: dict[str, str]) -> None:
    ENV_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(ENV_DIR, 0o700)

    ordered_keys = [
        "YOUTUBE_STREAM_KEY",
        "TWITCH_STREAM_KEY",
        "YOUTUBE_CLIENT_ID",
        "YOUTUBE_CLIENT_SECRET",
        "YOUTUBE_REFRESH_TOKEN",
        "YOUTUBE_BROADCAST_ID",
        "TWITCH_BOT_USERNAME",
        "TWITCH_OAUTH_TOKEN",
        "TWITCH_CHANNEL",
    ]
    lines = [
        "# AETHER RIFT v2.0 — Broadcast Credentials (strict chmod 0600, NEVER commit to Git)",
        "",
    ]
    seen = set()
    for k in ordered_keys:
        seen.add(k)
        lines.append(f"{k}={values.get(k, '')}")
    for k, v in sorted(values.items()):
        if k not in seen:
            lines.append(f"{k}={v}")

    payload = "\n".join(lines) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".stream.env.", dir=str(ENV_DIR))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            fp.write(payload)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(tmp_name, path)
        os.chmod(path, 0o600)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def main() -> int:
    print("=== AETHER RIFT v2.0 — Secure Broadcast Credential Setup (0600, Zero-Echo) ===")
    print(f"Target file: {ENV_PATH}")
    print("Press ENTER on any field to keep its current value (or skip optional fields).\n")

    current = load_existing(ENV_PATH)
    updated = dict(current)

    for key, label, is_secret, kind in FIELDS:
        status = "SET" if current.get(key) else "EMPTY"
        prompt = f"  [{status}] {label} ({key}): "
        while True:
            try:
                raw = getpass.getpass(prompt) if is_secret else input(prompt)
            except (EOFError, KeyboardInterrupt):
                print("\nAborted without modifying stream.env.")
                return 1
            if not raw.strip():
                break
            try:
                updated[key] = sanitize_value(kind, raw)
                break
            except ValueError as err:
                print(f"    Invalid input: {err} Please try again.")

    write_env_atomic(ENV_PATH, updated)

    print("\n=== Saved Securely (chmod 0600, values strictly redacted) ===")
    for k in [
        "YOUTUBE_STREAM_KEY",
        "TWITCH_STREAM_KEY",
        "YOUTUBE_CLIENT_ID",
        "YOUTUBE_CLIENT_SECRET",
        "YOUTUBE_REFRESH_TOKEN",
        "TWITCH_BOT_USERNAME",
        "TWITCH_OAUTH_TOKEN",
        "TWITCH_CHANNEL",
    ]:
        state = "[SET]" if updated.get(k) else "[EMPTY]"
        print(f"  {k:<24} {state}")

    if updated.get("YOUTUBE_CLIENT_ID") and updated.get("YOUTUBE_CLIENT_SECRET") and not updated.get("YOUTUBE_REFRESH_TOKEN"):
        try:
            ans = input("\nLaunch YouTube Live Chat OAuth2 consent now (`node broadcast/youtube_chat.mjs --auth`)? [Y/n]: ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            ans = "n"
        if ans in ("", "y", "yes", "o", "oui"):
            repo_root = Path(__file__).resolve().parent.parent
            subprocess.run(["node", str(repo_root / "broadcast" / "youtube_chat.mjs"), "--auth"], check=False)

    print("\nDone! Tell Antigravity in chat that your credentials are saved in ~/.config/aether-rift/stream.env.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
