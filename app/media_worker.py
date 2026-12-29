"""Isolated image validation and re-encoding worker.

This module runs in a separate short-lived process with a minimal environment
and a temporary working directory. It receives only the declared format name
and raw bytes over stdin/stdout, and returns re-encoded PNG bytes. It has no
database credentials, no media directory path and no network client code.
"""

from __future__ import annotations

import json
import sys
import warnings
from io import BytesIO

from PIL import Image, ImageOps

MAX_PIXELS = 16_000_000
MAX_DIMENSION = 8192
MAX_STORED = 24 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.filterwarnings("error", category=Image.DecompressionBombWarning)


class WorkerError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


class CappedImageBuffer(BytesIO):
    def write(self, data: bytes) -> int:
        if self.tell() + len(data) > MAX_STORED:
            raise WorkerError(413, "Decoded image is too large to store")
        return super().write(data)


def normalize_image(data: bytes, format_name: str) -> bytes:
    """Validate raster content and save only decoded pixels, without metadata."""
    try:
        source = BytesIO(data)
        with Image.open(source, formats=[format_name]) as image:
            if (
                image.format != format_name
                or getattr(image, "n_frames", 1) != 1
                or image.get_format_mimetype() == "image/apng"
            ):
                raise WorkerError(415, "Only single-frame PNG, JPEG and WebP images are allowed")
            width, height = image.size
            if max(width, height) > MAX_DIMENSION or width * height > MAX_PIXELS:
                raise WorkerError(413, "Image dimensions are too large")
            image.verify()
        source.seek(0)
        with Image.open(source, formats=[format_name]) as image:
            image.load()
            oriented = ImageOps.exif_transpose(image)
            alpha = "A" in oriented.getbands() or "transparency" in oriented.info
            pixels = oriented.convert("RGBA" if alpha else "RGB")
            pixels.info.clear()
            output = CappedImageBuffer()
            pixels.save(output, format="PNG")
            return output.getvalue()
    except WorkerError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise WorkerError(413, "Image dimensions are too large") from None
    except (OSError, ValueError, SyntaxError, EOFError):
        raise WorkerError(415, "Invalid or unsupported image") from None


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    try:
        if len(args) != 1 or args[0] not in {"PNG", "JPEG", "WEBP"}:
            raise WorkerError(415, "Invalid or unsupported image")
        data = sys.stdin.buffer.read()
        result = normalize_image(data, args[0])
        sys.stdout.buffer.write(result)
        sys.stdout.buffer.flush()
        return 0
    except WorkerError as error:
        sys.stderr.write(json.dumps({"code": error.status, "detail": error.detail}))
        return 1
    except Exception:  # noqa: BLE001 - never leak decoder details to the parent
        sys.stderr.write(json.dumps({"code": 415, "detail": "Invalid or unsupported image"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
