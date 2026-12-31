"""Scripted demo cases backed by the real pipeline (synthetic DICOM fixtures only).

Every case created here carries ``demo_seed=True`` so the whole set can be removed
without touching real data. Seeded reviews never reach the expert-feedback dataset.

Entry points:
- ``ensure_demo_seed``: startup hook, gated by ``VETMIND_DEMO_SEED=1``; only runs on an
  empty case store, so it never mixes into real data.
- ``seed_demo_cases`` / ``remove_demo_cases``: used by ``scripts/seed_demo.py``.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Callable, Literal, Optional

from app.dicom.fixtures import (
    brain_ct_study_files,
    brain_mri_study_files,
    cervical_mri_study_files,
    thoracolumbar_mri_study_files,
    thorax_xr_study_files,
)
from app.schemas.case import (
    CaseAssignmentUpdate,
    CasePriority,
    ReportDraftUpdate,
    ReviewFeedback,
    StructuredClinicalHistory,
)
from app.schemas.dicom import ConfirmClassificationRequest
from app.schemas.enums import ReviewAction, Species
from app.schemas.patient import PatientRecord
from app.services.case_columns import CaseQuery
from app.services.case_erasure import linked_ingest_ids

if TYPE_CHECKING:
    from app.container import AppContainer

log = logging.getLogger(__name__)

DEMO_CLINIC_NAME = ""
DEMO_CLINIC_ID = "clinic-demo-a"
DEMO_VET = "vet@demo.local"
DEMO_EXPERT = "expert@demo.local"
# Demo pet profiles use this id prefix so --remove can find them (PetRecord has no flag).
DEMO_PET_PREFIX = "pet-demo-"
# Issue #108: one clinic patient record per demo animal (removed with the demo set).
DEMO_PATIENT_PREFIX = "pat-demo-"

Stage = Literal["created", "analyzed", "assigned", "revision", "approved"]


def _cat_brain_mri(instances: int) -> list[tuple[str, bytes]]:
    """Every brain MR of the demo set is a cat's; the files must say so, or the AI stops."""
    return brain_mri_study_files(instances, species_word="FELINE")


_FIXTURES: dict[str, Callable[[int], list[tuple[str, bytes]]]] = {
    "brain_mri": _cat_brain_mri,
    "cervical_mri": cervical_mri_study_files,
    "thoracolumbar_mri": thoracolumbar_mri_study_files,
    "brain_ct": brain_ct_study_files,
    "thorax_xr": thorax_xr_study_files,
}


@dataclass(frozen=True)
class DemoPatient:
    patient_name: str
    species: Species
    breed: str
    age_years: float
    fixture: str
    instances: int
    stage: Stage
    days_ago: int
    priority: CasePriority
    history: StructuredClinicalHistory
    exam: str
    sex: Optional[str] = None
    review_comment: Optional[str] = None
    review_edits: dict[str, str] = field(default_factory=dict)


DEMO_PATIENTS: tuple[DemoPatient, ...] = (
    # Issue #108: Duman's first MRI four months earlier, so the newer study below has an
    # approved prior to compare with (prior-studies panel, side-by-side viewer, report).
    DemoPatient(
        patient_name="Duman",
        species=Species.FELINE,
        breed="British Shorthair",
        age_years=4,
        fixture="brain_mri",
        instances=12,
        stage="approved",
        days_ago=128,
        priority="normal",
        history=StructuredClinicalHistory(
            complaint="İlk jeneralize nöbet",
            onset="Akut",
            course="Stabil",
            relevant_history="Kapalı ortamda yaşıyor, toksin maruziyeti öyküsü yok.",
            medications="Yok",
        ),
        exam="Postiktal dönemde hafif sersemlik; sonrasında nörolojik muayene normal.",
        review_comment="İlk tetkik; takip MR'ı önerildi.",
    ),
    DemoPatient(
        patient_name="Duman",
        species=Species.FELINE,
        breed="British Shorthair",
        age_years=4,
        fixture="brain_mri",
        instances=12,
        stage="approved",
        days_ago=16,
        priority="normal",
        history=StructuredClinicalHistory(
            complaint="Tekrarlayan jeneralize nöbetler (son 3 ayda 4 kez)",
            onset="Kronik",
            course="Progresif",
            relevant_history="Kapalı ortamda yaşıyor, toksin maruziyeti öyküsü yok.",
            medications="Yok",
        ),
        exam="Nöbetler arası nörolojik muayene normal sınırlarda.",
        review_comment="Öneriler bölümüne doz ve takip planı eklendi.",
        review_edits={
            "edited_recommendations": (
                "Fenobarbital 2.5 mg/kg BID ile antiepileptik tedavi başlanması; 14. günde serum "
                "fenobarbital düzeyi ve karaciğer enzimleri kontrolü. Nöbet günlüğü tutulması. "
                "Nöbet sıklığı artarsa BOS analizi."
            ),
        },
    ),
    DemoPatient(
        patient_name="Zeytin",
        species=Species.CANINE,
        breed="Alman Kurdu",
        age_years=10,
        fixture="thorax_xr",
        instances=1,
        stage="approved",
        days_ago=23,
        priority="normal",
        history=StructuredClinicalHistory(
            complaint="Kronik öksürük ve egzersiz intoleransı",
            onset="Kronik",
            course="Progresif",
            relevant_history="Kalça displazisi öyküsü. Arka bacaklarda yavaş ilerleyen dengesizlik ayrıca izleniyor.",
            medications="Omega-3 takviyesi",
        ),
        exam="Solunum sesleri bilateral hafif sertleşmiş; kardiyak üfürüm duyulmadı.",
        sex="Dişi",
        review_comment="Taslak uygun bulundu.",
    ),
    DemoPatient(
        patient_name="Tarçın",
        species=Species.CANINE,
        breed="Fransız Bulldog",
        age_years=3,
        fixture="cervical_mri",
        instances=12,
        stage="revision",
        days_ago=10,
        priority="high",
        history=StructuredClinicalHistory(
            complaint="Boyun ağrısı, başını aşağıda tutma, dokunulunca bağırma",
            onset="Akut",
            course="Stabil",
            relevant_history="Bilinen hastalık yok.",
            medications="Tramadol (2 gün)",
        ),
        exam="Servikal hiperestezi. Yürüyüş ve postural reaksiyonlar normal.",
        review_comment=(
            "Steroid yanıtlı menenjit-arterit ayırıcı tanısı daha ayrıntılı tartışılmalı; "
            "BOS analizi önerisi ve vücut ısısı bilgisi eklenmeli."
        ),
    ),
    DemoPatient(
        patient_name="Paşa",
        species=Species.CANINE,
        breed="Dachshund",
        age_years=6,
        fixture="cervical_mri",
        instances=12,
        stage="assigned",
        days_ago=7,
        priority="urgent",
        history=StructuredClinicalHistory(
            complaint="Ani başlayan boyun ağrısı, dört bacakta güçsüzlük, başını kaldırmakta isteksizlik",
            onset="Akut",
            course="Progresif",
            relevant_history="Daha önce nörolojik şikâyet öyküsü yok. Aşıları güncel. Hafif kilolu.",
            medications="Meloksikam 0.1 mg/kg/gün (1 gündür)",
        ),
        exam="Tetraparezi, servikal hiperestezi; pelvik reflekslerde artış. Derin ağrı değerlendirilmedi.",
        sex="Erkek",
    ),
    DemoPatient(
        patient_name="Karamel",
        species=Species.CANINE,
        breed="Golden Retriever",
        age_years=9,
        fixture="brain_ct",
        instances=12,
        stage="analyzed",
        days_ago=6,
        priority="high",
        history=StructuredClinicalHistory(
            complaint="Ani başlayan baş eğikliği, gözlerde istemsiz hareket, dengesizlik",
            onset="Akut",
            course="Stabil",
            relevant_history="Hipotiroidi şüphesi (tetkik edilmedi).",
            medications="Yok",
        ),
        exam="Ataksi (dört bacak), baş eğikliği, nistagmus.",
    ),
    DemoPatient(
        patient_name="Fındık",
        species=Species.CANINE,
        breed="Dachshund",
        age_years=5,
        fixture="thoracolumbar_mri",
        instances=12,
        stage="analyzed",
        days_ago=2,
        priority="high",
        history=StructuredClinicalHistory(
            complaint="Arka bacaklarda ani güçsüzlük, sırtta ağrı",
            onset="Akut",
            course="Progresif",
            relevant_history="Merdivenden atladıktan sonra başladı.",
            medications="Yok",
        ),
        exam="Paraparezi, T3-L3 hiperestezi; derin ağrı korunuyor.",
        sex="Erkek",
    ),
    DemoPatient(
        patient_name="Pamuk",
        species=Species.FELINE,
        breed="Tekir",
        age_years=12,
        fixture="brain_mri",
        instances=12,
        stage="created",
        days_ago=6,
        priority="normal",
        history=StructuredClinicalHistory(
            complaint="Davranış değişikliği, sürekli aynı yöne dönme",
            onset="Kronik",
            course="Progresif",
            relevant_history="Hipertiroidi tedavisi altında.",
            medications="Metimazol",
        ),
        exam="Bilinç depresif; sola doğru dönme davranışı.",
    ),
)


# What the demo specialist writes when a sample case has no AI draft.
_MANUAL_REPORT = {
    "technique": "Örnek (sentetik) inceleme.",
    "findings": "Uzmanın elle yazdığı örnek bulgu metni. Gerçek hasta değildir.",
    "impression": "Örnek sonuç metni; klinik değerlendirme değildir.",
    "recommendations": "Klinik bulgularla birlikte değerlendirilmesi önerilir.",
}


def _history_text(p: DemoPatient) -> str:
    h = p.history
    return (
        f"Şikâyet: {h.complaint}. Başlangıç: {h.onset}, seyir: {h.course}. "
        f"Öykü: {h.relevant_history} İlaçlar: {h.medications}. "
        f"Nörolojik muayene: {p.exam}"
    )


def demo_case_ids(container: AppContainer) -> list[str]:
    return [c.case_id for c in container.repo.list_cases() if c.demo_seed]


def _slug(name: str) -> str:
    table = str.maketrans("ıİşŞğĞüÜöÖçÇ", "iissgguuoocc")
    return "".join(ch for ch in name.translate(table).lower() if ch.isalnum()) or "hasta"


def _demo_patient(container: AppContainer, p: DemoPatient, now: datetime) -> PatientRecord:
    """Find or create the clinic patient record for a demo animal (one per name)."""
    patient_id = f"{DEMO_PATIENT_PREFIX}{_slug(p.patient_name)}"
    existing = container.patient_store.get(patient_id)
    if existing is not None:
        return existing
    return container.patient_store.save(
        PatientRecord(
            patient_id=patient_id,
            clinic_id=DEMO_CLINIC_ID,
            owner_subject=DEMO_VET,
            name=p.patient_name,
            species=p.species,
            breed=p.breed,
            sex=p.sex,
            created_at=now - timedelta(days=p.days_ago),
        )
    )


def _seed_one(container: AppContainer, p: DemoPatient, now: datetime) -> str:
    repo = container.repo
    patient = _demo_patient(container, p, now)
    upload = container.dicom.upload(
        files=_FIXTURES[p.fixture](p.instances),
        patient_name=p.patient_name,
        species=p.species,
        breed=p.breed,
        clinical_history=_history_text(p),
        referring_clinic=DEMO_CLINIC_NAME,
    )
    case = container.dicom.confirm(
        upload.ingest_id,
        ConfirmClassificationRequest(
            imaging_source_permission_verified=True,
            imaging_analysis_consent_verified=True,
            # B2B: optional owner name only — owners have no account and get no email.
            owner_name=f"{p.patient_name} sahibi",
            patient_id=patient.patient_id,
        ),
    )
    # Flag before any review so feedback hooks can skip the case.
    case.demo_seed = True
    case.created_at = now - timedelta(days=p.days_ago)
    if case.dicom_study is not None:
        # Fixtures all carry one StudyDate; give each demo study its own date (prior studies).
        case.dicom_study.study_date = case.created_at.strftime("%Y%m%d")
    case.patient_age_years = p.age_years
    case.priority = p.priority
    case.clinical_history_structured = p.history
    case.owner_subject = DEMO_VET
    case.clinic_id = DEMO_CLINIC_ID
    repo.save_case(case)
    case_id = case.case_id

    if p.stage == "created":
        return case_id
    container.cases.analyze(case_id)

    if p.stage == "assigned":
        container.cases.update_assignment(
            case_id, CaseAssignmentUpdate(assigned_reviewer_id=DEMO_EXPERT, priority=p.priority)
        )
    elif p.stage in ("revision", "approved"):
        if container.cases.get_case(case_id).draft_report is None:
            # Outside the open AI modules nothing was drafted: the specialist writes the report.
            container.cases.init_manual_report(case_id)
            container.cases.save_draft_report(case_id, ReportDraftUpdate(editor_id=DEMO_EXPERT, **_MANUAL_REPORT))
        action = ReviewAction.APPROVE if p.stage == "approved" else ReviewAction.REQUEST_REVISION
        container.cases.submit_review(
            case_id,
            ReviewFeedback.model_validate(
                {"reviewer_id": DEMO_EXPERT, "action": action, "comment": p.review_comment, **p.review_edits}
            ),
        )
    return case_id


def seed_demo_cases(container: AppContainer) -> list[str]:
    """Create the demo set. Caller decides whether existing demo cases should go first."""
    now = datetime.now(timezone.utc)
    return [_seed_one(container, p, now) for p in DEMO_PATIENTS]


def remove_demo_cases(container: AppContainer) -> int:
    """Delete every ``demo_seed`` case plus its jobs, ingests, quarantine bytes,
    notifications and support threads. Real cases are never touched."""
    repo = container.repo
    doomed = [c for c in repo.list_cases() if c.demo_seed]
    ids = {c.case_id for c in doomed}
    for case in doomed:
        for ingest_id in linked_ingest_ids(repo, case):
            repo.delete_ingestion(ingest_id)
            container.quarantine.remove_ingest(ingest_id)
        repo.delete_case(case.case_id)
    if ids:
        container.notification_store.delete_for_cases(ids)
        for thread in container.messaging_store.list_threads():
            if thread.related_case_id in ids:
                container.messaging_store.delete_thread(thread.thread_id)
    for pet in container.workflow_store.list_pets():
        if pet.pet_id.startswith(DEMO_PET_PREFIX):
            container.workflow_store.delete_pet(pet.pet_id)
    for patient in container.patient_store.list():
        if patient.patient_id.startswith(DEMO_PATIENT_PREFIX):
            container.patient_store.delete(patient.patient_id)
    return len(doomed)


def ensure_demo_seed(container: AppContainer) -> list[str]:
    """Startup hook: seed only when enabled and the case store is completely empty."""
    if not container.settings.demo_seed:
        return []
    if container.repo.query_cases(CaseQuery(limit=1)):
        return []
    ids = seed_demo_cases(container)
    log.info("VETMIND_DEMO_SEED: created %d demo cases", len(ids))
    return ids


# --------------------------------------------------------------------------- multi-clinic world
# Issue #349: one fixed set of clinics, staff, patients and studies that the clinic isolation
# tests and the case-store benchmark both start from. Names, dates, stages and who did what
# are the same on every run; ids are made by the services, so tests read them from the result.
WORLD_PATIENT_PREFIX = "pat-world-"
# Each patient has a long-term study (approved months ago) and a recent one under review.
WORLD_STUDY_DAYS_AGO = (180, 2)


@dataclass(frozen=True)
class WorldClinic:
    clinic_id: str
    vet: str
    radiologist: str
    patients: tuple[str, ...]
    # False: built-in demo accounts (VETMIND_DEMO_ACCOUNTS=1). True: the seed creates them.
    creates_staff: bool = False


CLINIC_WORLD: tuple[WorldClinic, ...] = (
    WorldClinic("clinic-demo-a", "vet@demo.local", "expert@demo.local", ("WorldPamukA", "WorldDumanA")),
    WorldClinic("clinic-demo-b", "vet-b@demo.local", "expert-b@demo.local", ("WorldKarabasB", "WorldZeytinB")),
    WorldClinic(
        "clinic-world-c", "vet-c@world.local", "rad-c@world.local", ("WorldBoncukC", "WorldTarcinC"), creates_staff=True
    ),
)


@dataclass
class SeededClinic:
    clinic: WorldClinic
    case_ids: list[str] = field(default_factory=list)
    ingest_ids: list[str] = field(default_factory=list)
    patient_ids: list[str] = field(default_factory=list)

    @property
    def markers(self) -> list[str]:
        """Strings that must never appear in another clinic's responses."""
        return [*self.clinic.patients, *self.case_ids, *self.ingest_ids, *self.patient_ids]


def seed_clinic_world(container: AppContainer, *, staff_password: str) -> dict[str, SeededClinic]:
    """Create ``CLINIC_WORLD`` through the real services, acting as each clinic's own staff.

    Per patient: a clinic patient record, an approved study 180 days old, and a study from
    2 days ago assigned to the clinic's radiologist, with a message from the vet. Approvals,
    assignments and messages produce the same notifications and live events as in use.
    Synthetic DICOM fixtures only. ``staff_password`` is set for staff the seed creates.
    """
    from app.auth.principal import AuthPrincipal
    from app.schemas.case import CaseMessageCreate
    from app.schemas.workflow import ManagedRole, ManagedUserCreate

    admin = AuthPrincipal(subject="admin@demo.local", role="admin", via="jwt")
    now = datetime.now(timezone.utc)
    world: dict[str, SeededClinic] = {}
    for clinic in CLINIC_WORLD:
        if clinic.creates_staff:
            staff: tuple[tuple[str, ManagedRole], ...] = ((clinic.vet, "vet"), (clinic.radiologist, "expert"))
            for email, role in staff:
                container.workflow.create_user(
                    ManagedUserCreate(email=email, password=staff_password, role=role, clinic_id=clinic.clinic_id),
                    principal=admin,
                )
        vet = AuthPrincipal(subject=clinic.vet, role="vet", via="jwt", clinic_id=clinic.clinic_id)
        rad = AuthPrincipal(subject=clinic.radiologist, role="expert", via="jwt", clinic_id=clinic.clinic_id)
        seeded = world[clinic.clinic_id] = SeededClinic(clinic)
        for name in clinic.patients:
            patient = container.patient_store.save(
                PatientRecord(
                    patient_id=f"{WORLD_PATIENT_PREFIX}{_slug(name)}",
                    clinic_id=clinic.clinic_id,
                    owner_subject=clinic.vet,
                    name=name,
                    species=Species.FELINE,
                    created_at=now - timedelta(days=max(WORLD_STUDY_DAYS_AGO)),
                )
            )
            seeded.patient_ids.append(patient.patient_id)
            for days_ago in WORLD_STUDY_DAYS_AGO:
                upload = container.dicom.upload(
                    files=_cat_brain_mri(3),
                    patient_name=name,
                    species=Species.FELINE,
                    clinical_history="Synthetic multi-clinic world.",
                    principal=vet,
                )
                case = container.dicom.confirm(
                    upload.ingest_id,
                    ConfirmClassificationRequest(
                        imaging_source_permission_verified=True,
                        imaging_analysis_consent_verified=True,
                        patient_id=patient.patient_id,
                    ),
                    principal=vet,
                )
                case.demo_seed = True
                case.created_at = now - timedelta(days=days_ago)
                if case.dicom_study is not None:
                    case.dicom_study.study_date = case.created_at.strftime("%Y%m%d")
                container.repo.save_case(case)
                container.cases.analyze(case.case_id, principal=vet)
                container.cases.update_assignment(
                    case.case_id, CaseAssignmentUpdate(assigned_reviewer_id=clinic.radiologist, priority="normal")
                )
                if days_ago == max(WORLD_STUDY_DAYS_AGO):
                    container.cases.submit_review(
                        case.case_id,
                        ReviewFeedback.model_validate(
                            {"reviewer_id": clinic.radiologist, "action": ReviewAction.APPROVE}
                        ),
                        principal=rad,
                    )
                else:
                    container.cases.post_message(
                        case.case_id, CaseMessageCreate(body=f"{name}: synthetic question."), principal=vet
                    )
                seeded.case_ids.append(case.case_id)
                seeded.ingest_ids.append(upload.ingest_id)
    return world
