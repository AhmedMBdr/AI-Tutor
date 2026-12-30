from __future__ import annotations

from pathlib import Path

from PIL import Image, UnidentifiedImageError

from app.prep.models import ExtractedDiagram

_DHASH_HAMMING_THRESHOLD = 4


def compute_dhash(image_path: Path, hash_size: int = 8) -> int:
    """Compute a difference hash (dHash) for fast perceptual duplicate detection."""
    with Image.open(image_path) as img:
        gray = img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
        pixels = list(getattr(gray, "get_flattened_data", gray.getdata)())

    bits = 0
    stride = hash_size + 1
    bit_pos = 0
    for row in range(hash_size):
        row_offset = row * stride
        for col in range(hash_size):
            if pixels[row_offset + col + 1] > pixels[row_offset + col]:
                bits |= 1 << bit_pos
            bit_pos += 1
    return bits


def filter_extracted_diagrams(
    diagrams: list[ExtractedDiagram],
    assets_dir: Path,
    *,
    min_width: int = 200,
    min_height: int = 150,
    max_aspect_ratio: float = 5.0,
    max_duplicate_pages: int = 2,
) -> tuple[list[ExtractedDiagram], int]:
    """Drop tiny icons, wide/tall banners, and repeated logos across pages; delete dropped PNGs."""
    if not diagrams:
        return [], 0

    dropped_indices: set[int] = set()
    candidates: list[tuple[int, ExtractedDiagram, int]] = []

    for idx, diag in enumerate(diagrams):
        img_path = assets_dir / diag.filename
        if not img_path.is_file():
            dropped_indices.add(idx)
            continue
        try:
            with Image.open(img_path) as img:
                width, height = img.size
        except (OSError, UnidentifiedImageError):
            dropped_indices.add(idx)
            continue

        if width < min_width or height < min_height:
            dropped_indices.add(idx)
            continue
        aspect = max(width / height, height / width)
        if aspect > max_aspect_ratio:
            dropped_indices.add(idx)
            continue

        try:
            dhash = compute_dhash(img_path)
        except (OSError, UnidentifiedImageError):
            dropped_indices.add(idx)
            continue
        candidates.append((idx, diag, dhash))

    # Group near-identical images by dHash Hamming distance to drop repeated slide logos/headers.
    clusters: list[list[tuple[int, ExtractedDiagram, int]]] = []
    for item in candidates:
        placed = False
        for cluster in clusters:
            if (item[2] ^ cluster[0][2]).bit_count() <= _DHASH_HAMMING_THRESHOLD:
                cluster.append(item)
                placed = True
                break
        if not placed:
            clusters.append([item])

    for cluster in clusters:
        distinct_pages = {
            diag.page_number if diag.page_number is not None else -idx - 1
            for idx, diag, _ in cluster
        }
        if len(distinct_pages) >= max_duplicate_pages:
            for idx, _, _ in cluster:
                dropped_indices.add(idx)

    kept: list[ExtractedDiagram] = []
    for idx, diag in enumerate(diagrams):
        if idx in dropped_indices:
            (assets_dir / diag.filename).unlink(missing_ok=True)
        else:
            kept.append(diag)

    return kept, len(dropped_indices)
