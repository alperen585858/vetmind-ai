"""Document OCR stub adapter (ISS-ING-05 surface)."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from app.ingest.documents import DefaultDocumentTextAdapter
from app.schemas.enums import FileContentKind


class _OcrHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        _ = self.rfile.read(length)
        body = json.dumps({"text": "Stub OCR line for draft context."}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        return


def test_image_uses_ocr_endpoint_when_configured() -> None:
    server = HTTPServer(("127.0.0.1", 0), _OcrHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        adapter = DefaultDocumentTextAdapter(
            ocr_endpoint=f"http://127.0.0.1:{port}/ocr",
            ocr_timeout_s=5.0,
        )
        text, truncated = adapter.extract(FileContentKind.PNG, b"\x89PNG", "scan.png")
        assert text is not None
        assert "Stub OCR line" in text
        assert truncated is False
    finally:
        server.shutdown()


def test_image_without_endpoint_returns_stub() -> None:
    adapter = DefaultDocumentTextAdapter()
    text, _ = adapter.extract(FileContentKind.JPEG, b"\xff\xd8", "photo.jpg")
    assert text is not None
    assert "OCR/caption model not attached" in text


def _blank_pdf() -> bytes:
    from io import BytesIO

    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def test_scanned_pdf_goes_to_ocr_when_configured() -> None:
    """A PDF without a text layer (a scan) is read by OCR like an image, when OCR is attached."""
    server = HTTPServer(("127.0.0.1", 0), _OcrHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        adapter = DefaultDocumentTextAdapter(ocr_endpoint=f"http://127.0.0.1:{server.server_address[1]}/ocr", ocr_timeout_s=5.0)
        text, _ = adapter.extract(FileContentKind.PDF, _blank_pdf(), "scan.pdf")
        assert text is not None and "Stub OCR line" in text
    finally:
        server.shutdown()


def test_scanned_pdf_without_ocr_says_so() -> None:
    text, _ = DefaultDocumentTextAdapter().extract(FileContentKind.PDF, _blank_pdf(), "scan.pdf")
    assert text == "[PDF contained no extractable text layer.]"
