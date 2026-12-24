"""The two notes the program writes when an image model gives no findings, in both report languages.

Findings are stored in Turkish. An English report gets the same note in English from here; the
model's own sentences are not touched.
"""

from __future__ import annotations

import re

_QUALITY = {
    "tr": "{modality} incelemesinden {images} kesit modele gönderildi, model bulgu yazmadı. "
    "Görüntü kalitesi ya da kesit sayısı yetersiz olabilir.",
    "en": "{images} images of the {modality} study were sent to the model; it wrote no findings. "
    "Image quality or the number of images may be insufficient.",
}
_REGION = {
    "tr": "Görüntü modeli {images} kesite baktı ({localizers} tanesi lokalizer), bulgu yazmadı. "
    "Bu, patoloji yokluğu veya varlığı anlamına gelmez — tüm serilerin uzman radyolog "
    "tarafından incelenmesi gerekir.",
    "en": "The image model looked at {images} images ({localizers} of them localizers) and wrote no findings. "
    "This does not mean that pathology is absent or present — a radiologist must review all series.",
}
_QUALITY_UNCERTAINTY = {
    "tr": "Teknik gözlem; klinik lezyon değerlendirmesi değildir.",
    "en": "Technical observation; not an assessment of a clinical lesion.",
}
_REGION_UNCERTAINTY = {
    "tr": "Model bulgu yazmadığı için eklenen teknik not; lezyon iddiası değildir.",
    "en": "Technical note added because the model wrote no findings; not a claim about a lesion.",
}
QUALITY_UNCERTAINTY_TR = _QUALITY_UNCERTAINTY["tr"]
REGION_UNCERTAINTY_TR = _REGION_UNCERTAINTY["tr"]


def quality_note_tr(modality: str, images: int) -> str:
    return _QUALITY["tr"].format(modality=modality, images=images)


def region_note_tr(images: int, localizers: int) -> str:
    return _REGION["tr"].format(images=images, localizers=localizers)


def _pattern(template: str) -> re.Pattern[str]:
    # re.escape turns "{images}" into "\{images\}".
    return re.compile(re.sub(r"\\\{(\w+)\\\}", r"(?P<\1>.+?)", re.escape(template)))


_KNOWN = [
    (_pattern(note["tr"]), note["en"]) for note in (_QUALITY, _REGION, _QUALITY_UNCERTAINTY, _REGION_UNCERTAINTY)
]


def in_report_language(text: str, language: str) -> str:
    """``text`` in English when it is one of these notes and the report is English; else unchanged."""
    if language == "en":
        for pattern, english in _KNOWN:
            if found := pattern.fullmatch(text.strip()):
                return english.format(**found.groupdict())
    return text
