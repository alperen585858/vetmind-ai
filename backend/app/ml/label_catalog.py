"""Finding types a radiologist can pick when marking an image (training labels).

Codes match the ones the vision models use (e.g. CARDIOMEGALY_SUSPECTED from the X-ray
entrypoint), so a mark drawn today lines up with a model's output later. "OTHER" keeps the
list short: the radiologist then writes the finding in their own words.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class LabelType:
    code: str
    group: str  # thorax | abdomen | msk | neuro | other
    tr: str
    en: str


LABEL_CATALOG: tuple[LabelType, ...] = (
    LabelType("CARDIOMEGALY_SUSPECTED", "thorax", "Kardiyomegali", "Cardiomegaly"),
    LabelType("PLEURAL_EFFUSION_SUSPECTED", "thorax", "Plevral efüzyon", "Pleural effusion"),
    LabelType("PULMONARY_OPACITY", "thorax", "Pulmoner opasite", "Pulmonary opacity"),
    LabelType("PULMONARY_NODULE_SUSPECTED", "thorax", "Pulmoner nodül / kitle", "Pulmonary nodule / mass"),
    LabelType("PULMONARY_EDEMA_SUSPECTED", "thorax", "Pulmoner ödem", "Pulmonary edema"),
    LabelType("PNEUMOTHORAX_SUSPECTED", "thorax", "Pnömotoraks", "Pneumothorax"),
    LabelType("GI_FOREIGN_BODY", "abdomen", "Yabancı cisim", "Foreign body"),
    LabelType("GI_OBSTRUCTION", "abdomen", "Bağırsak tıkanıklığı", "Intestinal obstruction"),
    LabelType("ABDOMINAL_MASS", "abdomen", "Abdominal kitle", "Abdominal mass"),
    LabelType("HEPATOMEGALY", "abdomen", "Hepatomegali", "Hepatomegaly"),
    LabelType("UROLITH", "abdomen", "Ürolit (taş)", "Urolith (stone)"),
    LabelType("FRACTURE", "msk", "Kırık", "Fracture"),
    LabelType("LUXATION", "msk", "Çıkık", "Luxation"),
    LabelType("HIP_DYSPLASIA", "msk", "Kalça displazisi", "Hip dysplasia"),
    LabelType("OSTEOARTHRITIS", "msk", "Osteoartrit", "Osteoarthritis"),
    LabelType("DISC_EXTRUSION", "neuro", "Disk ekstrüzyonu / herni", "Disc extrusion / herniation"),
    LabelType("SPINAL_CORD_COMPRESSION", "neuro", "Omurilik basısı", "Spinal cord compression"),
    LabelType("BRAIN_MASS", "neuro", "Beyin kitlesi", "Brain mass"),
    LabelType("HYDROCEPHALUS", "neuro", "Hidrosefali", "Hydrocephalus"),
    LabelType("OTHER", "other", "Diğer", "Other"),
)

_BY_CODE = {lt.code: lt for lt in LABEL_CATALOG}


def label_for(code: str) -> LabelType | None:
    return _BY_CODE.get(code)


def catalog_rows() -> list[dict[str, str]]:
    return [asdict(lt) for lt in LABEL_CATALOG]
