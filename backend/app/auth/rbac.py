"""Role-based access helpers for VetMind demo roles."""

from __future__ import annotations

# Capability strings used by require_capability(...)
CAP_CASE_WRITE = "cases:write"
CAP_CASE_READ = "cases:read"
CAP_ANALYZE = "analyze"
CAP_REVIEW = "review"
# Accept/reject for the report ≠ expert verification for training export (P1.8).
CAP_TRAINING_VERIFY = "training:verify"
CAP_DICOM = "dicom"
CAP_DOCUMENTS = "documents"
CAP_RAG_SEARCH = "rag:search"
CAP_RAG_ADMIN = "rag:admin"
CAP_ADMIN = "admin"
CAP_CLINIC_MANAGE = "clinic:manage"
CAP_USERS_ADMIN = "users:admin"
CAP_MESSAGES = "messages:write"

# Auth-off "demo" principal (no role picked): enough for bitirme demo flows, NOT full admin (*).
# With auth off a caller can still pick the admin role through the demo role switch
# (auth/deps.py); VETMIND_ALLOW_INSECURE_DEMO=1 makes every caller the "*" service role.
_DEMO_CAPS = frozenset(
    {
        CAP_CASE_WRITE,
        CAP_CASE_READ,
        CAP_ANALYZE,
        CAP_REVIEW,
        CAP_DICOM,
        CAP_DOCUMENTS,
        CAP_RAG_SEARCH,
        CAP_MESSAGES,
        CAP_CLINIC_MANAGE,
    }
)

ROLE_CAPABILITIES: dict[str, frozenset[str]] = {
    "demo": _DEMO_CAPS,
    "service": frozenset({"*"}),
    "admin": frozenset({"*"}),
    "vet": frozenset(
        {
            CAP_CASE_WRITE,
            CAP_CASE_READ,
            CAP_ANALYZE,
            CAP_DICOM,
            CAP_DOCUMENTS,
            CAP_RAG_SEARCH,
            CAP_CLINIC_MANAGE,
            CAP_MESSAGES,
        }
    ),
    "expert": frozenset(
        {
            CAP_CASE_READ,
            CAP_ANALYZE,
            CAP_REVIEW,
            CAP_TRAINING_VERIFY,
            CAP_RAG_SEARCH,
            CAP_DICOM,  # read/confirm path during review demos
            CAP_MESSAGES,
        }
    ),
    "clinic_owner": frozenset(
        {
            CAP_CASE_READ,
            CAP_RAG_SEARCH,
            CAP_CLINIC_MANAGE,
            CAP_DICOM,  # read linked case studies in clinic worklist
            CAP_MESSAGES,  # talk to the clinic's vets and radiologists
        }
    ),
}


def role_has_capability(role: str, capability: str) -> bool:
    caps = ROLE_CAPABILITIES.get(role, frozenset())
    if "*" in caps:
        return True
    return capability in caps
