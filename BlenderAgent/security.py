"""Local transport security for the BlenderAgent HTTP bridge.

Phase 1 hardening (feature/mcp-hardening-and-evolution):

- **Internal token (mandatory).** The Node bridge and the addon share a
  secret resolved identically on both sides:
  1. env ``BLENDER_AGENT_TOKEN``;
  2. a token file — env ``BLENDER_AGENT_TOKEN_FILE`` or
     ``~/.blender-agent/token``. The addon creates it (dir 0700, file
     0600) when missing; the Node side only reads it.
  The token is compared with :func:`hmac.compare_digest` and is never
  logged or returned in any response.

- **Origin/Host defence.** Legitimate clients are local processes, not
  browsers: any request carrying an ``Origin`` header is rejected, and
  the ``Host`` header must name a loopback host (DNS-rebinding guard).

- **Body size cap.** ``BLENDER_AGENT_MAX_BODY_BYTES`` (default 8 MiB).

- **File path guard.** Paths handed to file/render/import/export tools
  must resolve (symlinks included) under an allowed root:
  ``BLENDER_AGENT_ALLOWED_DIRS`` (``os.pathsep``-separated) or, by
  default, a dedicated workspace (``~/.blender-agent/workspace``) and
  the system temp directory. The whole home directory is NOT a default
  root (production policy, tightened after the Phase 1 review): grant
  project directories explicitly via the env var.
  Set ``BLENDER_AGENT_FILE_GUARD=0`` to disable (compatibility escape
  hatch; a warning is logged at startup).
"""

from __future__ import annotations

import hmac
import logging
import os
import secrets
import tempfile
from pathlib import Path
from typing import Any, Mapping, Optional

logger = logging.getLogger("BlenderAgent.security")

_TOKEN: Optional[str] = None

_DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024

# Body keys whose string values are filesystem paths guarded centrally.
# Coverage audited against every handler (Phase 1 review): these are
# all the keys any handler treats as a file or directory path.
# Deliberately NOT guarded: "path" (the /batch route path), "parentPath"
# (collection hierarchy), "pathMode" (export enum), "dataPath"
# (animation). The texture-slot keys (baseColor, normal, metallic,
# roughness) carry file paths only in material_create_pbr_from_textures;
# elsewhere they hold arrays/numbers, which the guard ignores because
# it only validates absolute-path-looking strings.
PATH_KEYS = frozenset({
    "filepath", "file_path", "output_path", "outputpath",
    "filepathPrefix", "outputPath", "outputDir", "outputDirectory",
    "imagePath", "baseColor", "normal", "metallic", "roughness",
})


class SecurityError(Exception):
    """Raised for auth/origin failures; carries an HTTP status + code."""

    def __init__(self, message: str, *, status: int, error_code: str) -> None:
        super().__init__(message)
        self.status = status
        self.error_code = error_code


class PathNotAllowedError(Exception):
    """Raised when a file path escapes the allowed roots."""

    error_code = "PATH_NOT_ALLOWED"

    def __init__(self, path: str) -> None:
        super().__init__(
            f"Path is outside the allowed directories: {path}. "
            "Extend BLENDER_AGENT_ALLOWED_DIRS or disable the guard with "
            "BLENDER_AGENT_FILE_GUARD=0."
        )
        self.path = path


# ----------------------------------------------------------------------------
# Token
# ----------------------------------------------------------------------------

def _token_file() -> Path:
    raw = os.environ.get("BLENDER_AGENT_TOKEN_FILE")
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".blender-agent" / "token"


def get_token() -> str:
    """Resolve (and memoise) the shared internal token. Addon side may
    create the token file; this is the single source of truth."""
    global _TOKEN
    if _TOKEN is not None:
        return _TOKEN
    env_token = os.environ.get("BLENDER_AGENT_TOKEN", "").strip()
    if env_token:
        _TOKEN = env_token
        return _TOKEN
    token_file = _token_file()
    try:
        if token_file.is_file():
            _TOKEN = token_file.read_text(encoding="utf-8").strip()
            if _TOKEN:
                return _TOKEN
    except OSError:
        logger.warning("could not read token file %s", token_file)
    # Create a fresh token file with restrictive permissions.
    _TOKEN = secrets.token_hex(32)
    try:
        token_file.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(token_file.parent, 0o700)
        except OSError:
            pass
        fd = os.open(token_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(_TOKEN + "\n")
        logger.info("BlenderAgent token written to %s (0600)", token_file)
    except OSError:
        logger.warning("could not write token file %s; token is ephemeral", token_file)
    return _TOKEN


def check_request(headers: Mapping[str, str]) -> None:
    """Validate Origin, Host and the internal token. Raises SecurityError."""
    if headers.get("Origin"):
        raise SecurityError(
            "Browser-originated requests are not accepted.",
            status=403, error_code="ORIGIN_FORBIDDEN",
        )
    host = (headers.get("Host") or "").strip().lower()
    host_name = host.rsplit(":", 1)[0] if ":" in host else host
    if host_name not in {"127.0.0.1", "localhost", "::1", "[::1]"}:
        raise SecurityError(
            "Host header must be a loopback address.",
            status=403, error_code="HOST_FORBIDDEN",
        )
    auth = headers.get("Authorization") or ""
    presented = ""
    if auth.lower().startswith("bearer "):
        presented = auth[7:].strip()
    if not presented:
        presented = (headers.get("X-Blender-Agent-Token") or "").strip()
    # Resolve unconditionally: first contact creates the token file so
    # the bridge can discover it (never short-circuit past get_token()).
    expected = get_token()
    if not presented or not hmac.compare_digest(presented, expected):
        raise SecurityError(
            "Missing or invalid internal token. The MCP bridge and the "
            "Blender addon must share BLENDER_AGENT_TOKEN or the token file.",
            status=401, error_code="UNAUTHORIZED",
        )


def max_body_bytes() -> int:
    raw = os.environ.get("BLENDER_AGENT_MAX_BODY_BYTES", "")
    try:
        value = int(raw) if raw else _DEFAULT_MAX_BODY_BYTES
    except ValueError:
        value = _DEFAULT_MAX_BODY_BYTES
    return max(1024, value)


# ----------------------------------------------------------------------------
# File path guard
# ----------------------------------------------------------------------------

def file_guard_enabled() -> bool:
    return os.environ.get("BLENDER_AGENT_FILE_GUARD", "1").lower() not in {
        "0", "false", "no", "off",
    }


def workspace_dir() -> Path:
    """Dedicated default work root, next to the token file."""
    return _token_file().parent / "workspace"


def ensure_workspace() -> None:
    try:
        workspace_dir().mkdir(parents=True, exist_ok=True)
    except OSError:
        logger.warning("could not create workspace dir %s", workspace_dir())


def allowed_roots() -> list[Path]:
    raw = os.environ.get("BLENDER_AGENT_ALLOWED_DIRS", "")
    roots: list[Path] = []
    if raw:
        for part in raw.split(os.pathsep):
            part = part.strip()
            if part:
                roots.append(Path(part).expanduser())
    if not roots:
        # Production policy: dedicated workspace + temp only. The home
        # directory as a whole is intentionally NOT a default root.
        roots = [workspace_dir(), Path(tempfile.gettempdir())]
    resolved: list[Path] = []
    for root in roots:
        try:
            resolved.append(root.resolve())
        except OSError:
            resolved.append(root)
    return resolved


def validate_path(raw_path: str) -> str:
    """Resolve *raw_path* (symlinks included) and require it to live
    under an allowed root. Returns the resolved absolute path."""
    resolved = Path(raw_path).expanduser().resolve()
    for root in allowed_roots():
        if resolved == root or root in resolved.parents:
            return str(resolved)
    raise PathNotAllowedError(raw_path)


def guard_body_paths(body: Any) -> None:
    """Validate every path-looking value in a request body (top level
    and one level of nesting, which covers batch payloads)."""
    if not file_guard_enabled() or not isinstance(body, dict):
        return

    def check(container: dict[str, Any]) -> None:
        for key, value in container.items():
            if key in PATH_KEYS and isinstance(value, str) and value:
                if os.path.isabs(value):
                    validate_path(value)
            elif isinstance(value, dict):
                check(value)
            elif isinstance(value, list):
                for item in value:
                    if isinstance(item, dict):
                        check(item)

    check(body)
