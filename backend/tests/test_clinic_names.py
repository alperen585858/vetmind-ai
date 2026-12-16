"""The clinic's own name: who may set it, where it appears, and that old cases keep theirs."""

from __future__ import annotations

from pathlib import Path

from tests.test_care_alerts import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

URL = "/api/v1/clinic/name"


def test_new_cases_carry_the_name_and_old_ones_stay(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, owner = _token(c, "vet@demo.local"), _token(c, "clinic-owner@demo.local")
    before = _demo_upload_confirm_analyze(c, headers=_hdr(vet))

    res = c.put(URL, json={"name": "  Örnek \n Veteriner   Kliniği "}, headers=_hdr(owner))
    assert (res.status_code, res.json()) == (200, {"name": "Örnek Veteriner Kliniği"})
    assert c.get("/api/v1/clinic/stats", headers=_hdr(owner)).json()["clinic_name"] == "Örnek Veteriner Kliniği"

    uploaded = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    typed = c.post(
        "/api/v1/cases",
        json={"patient_name": "Test", "species": "canine", "modality": "MR", "anatomical_region": "BRAIN"},
        headers=_hdr(vet),
    )
    assert typed.status_code in (200, 201), typed.text
    repo = c.app.state.container.repo
    names = [repo.get_case(i).referring_clinic for i in (before, uploaded, typed.json()["case_id"])]
    assert not names[0]
    assert names[1:] == ["Örnek Veteriner Kliniği"] * 2

    # Another name later: the cases that exist keep the one they were created with.
    assert c.put(URL, json={"name": ""}, headers=_hdr(owner)).json() == {"name": None}
    assert repo.get_case(uploaded).referring_clinic == "Örnek Veteriner Kliniği"


def test_only_the_clinic_owner_sets_it_and_only_for_their_clinic(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    assert c.put(URL, json={"name": "X"}).status_code == 401
    for other in ("vet@demo.local", "expert@demo.local"):
        assert c.put(URL, json={"name": "X"}, headers=_hdr(_token(c, other))).status_code == 403
    owner = _hdr(_token(c, "clinic-owner@demo.local"))
    assert c.put(URL, json={"name": "x" * 121}, headers=owner).status_code == 422
    assert c.put(URL, json={"name": "X", "clinic_id": "other"}, headers=owner).status_code == 422
    assert c.put(URL, json={"name": "X"}, headers=owner).status_code == 200
    names = c.app.state.container.clinic_names
    assert (names.get("clinic-demo-a"), names.get("other"), names.get(None)) == ("X", None, None)
