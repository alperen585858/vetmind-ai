"""English texts of the architecture diagram (``architecture_status`` writes Turkish).

The diagram is built once, in Turkish, for the admin page and docs/AI_MIMARISI.md. For an
English reader its fixed texts are swapped here; model names, versions and times stay as they
are. tests/test_architecture_status.py fails when a box has a text without an entry.
"""

from __future__ import annotations

import re
from typing import Any

_TEXTS = {
    "Dosya Yükleme": "File upload",
    "Karantina": "Quarantine",
    "SHA256 + manifest · virüs taraması açık": "SHA256 + manifest · virus scan on",
    "SHA256 + manifest · virüs taraması kapalı": "SHA256 + manifest · virus scan off",
    "Virüs tarayıcı": "Virus scanner",
    "DICOM Okuyucu": "DICOM reader",
    "Doküman Okuyucu": "Document reader",
    "OCR servisi": "OCR service",
    "Metin çıkarma (OCR yok)": "Text extraction (no OCR)",
    "Tür / Modalite / Bölge Sınıflandırma": "Species / modality / region classification",
    "Kurallar + LLM": "Rules + LLM",
    "Yalnızca kurallar": "Rules only",
    "LLM desteği": "LLM support",
    "Kullanıcı Onayı": "User confirmation",
    "Sınıflandırma onaylanınca vaka açılır": "The case opens once the classification is confirmed",
    "Görüntü + Metin": "Image + text",
    "X-Ray Vision Modeli": "X-ray vision model",
    "CT 3D Modeli": "CT 3D model",
    "MRI Modeli": "MRI model",
    "Manuel inceleme": "Manual review",
    "Bu tetkik için model yok": "No model for this study",
    "VLM modeli": "VLM model",
    "Model Girdisi Hazırlama": "Model input preparation",
    "Seri seçimi · görüntü kalitesi · piksel izni": "Series selection · image quality · pixel permission",
    "Piksel analizi izni": "Pixel analysis permission",
    "AI Model Router": "AI model router",
    "Yalnızca gerçek modeller öncelikli": "Real models take priority",
    "Gerçek + mock birlikte": "Real + mock together",
    "Yürütme politikası": "Execution policy",
    "Yapılandırılmış Bulgular + Kanıt": "Structured findings + evidence",
    "Normalize · birleştirme · kanıt görüntüleri": "Normalisation · merging · evidence images",
    "RAG Bilgi Bankası": "RAG knowledge base",
    "İstenen embedding": "Requested embedding",
    "Çalışan embedding": "Running embedding",
    "Uyarı": "Warning",
    "Rapor LLM": "Report LLM",
    "Şablon (mock)": "Template (mock)",
    "Sağlayıcı": "Provider",
    "Hakem (doğrulayıcı)": "Judge (verifier)",
    "Son taslak": "Last draft",
    "KVKK maskeleme · prompt-injection temizleme · uzman dersleri":
        "Personal data masking · prompt-injection cleaning · expert lessons",
    "Rapor Doğrulama": "Report validation",
    "ReportValidator + atıf kontrolü": "ReportValidator + citation check",
    "Veteriner Radyolog İncelemesi": "Veterinary radiologist review",
    "Onay · red · revizyon": "Approve · reject · revise",
    "Onaylı Rapor": "Approved report",
    "Değişmez sürüm → PDF": "Immutable version → PDF",
    "Yeni pipeline adımı": "New pipeline step",
    "Kapalı": "Off",
    "açık": "on",
    "kapalı": "off",
    "yok": "none",
    "henüz yok": "none yet",
}

# Texts with a value inside.
_PARTS = (
    (re.compile(r"^(\d+) vaka inceleme bekliyor$"), r"\1 case(s) waiting for review"),
    (re.compile(r"^(\d+) onaylı rapor$"), r"\1 approved report(s)"),
    (re.compile(r"^tiny sözleşme modeli \(mock\)"), "tiny contract model (mock)"),
    (re.compile(r"analize alınmaz$"), "not used in analysis"),
    (re.compile(r"^gerçek ·"), "real ·"),
    (re.compile(r"· son kullanım "), "· last used "),
    (re.compile(r"· bellek$"), "· memory"),
)


def _text(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    if value in _TEXTS:
        return _TEXTS[value]
    for pattern, english in _PARTS:
        value = pattern.sub(english, value)
    return value


def in_english(architecture: dict[str, Any]) -> dict[str, Any]:
    """``build_architecture`` output with its texts in English; nothing else changes."""
    nodes = {}
    for node_id, node in architecture["nodes"].items():
        out = dict(node)
        for key in ("label", "detail", "branch_label", "doc_detail"):
            if key in out:
                out[key] = _text(out[key])
        out["info"] = {_text(k): _text(v) for k, v in node["info"].items()}
        nodes[node_id] = out
    return {**architecture, "nodes": nodes}
