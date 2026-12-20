"""A clinic can sign itself up: the owner names it, the server makes a fresh clinic id, an admin
activates the owner, and the owner then adds their own staff. Nobody can join an existing clinic
by signing up."""

from __future__ import annotations

from pathlib import Path

from tests.test_email_verification import GOOD_PASSWORD, _admin, _app, _token_from_outbox, _verify

OWNER = "owner@yeni-klinik.test"


def _signup(client, **body):
    payload = {"email": OWNER, "password": GOOD_PASSWORD, "role": "clinic_owner", "clinic_name": "Patiler Veteriner"}
    payload.update(body)
    return client.post("/api/v1/auth/register", json=payload)


def test_a_clinic_owner_signs_up_a_new_named_clinic_that_waits_for_activation(tmp_path: Path) -> None:
    client, container = _app(tmp_path)
    assert _signup(client).status_code == 202
    user = container.workflow_store.get_user(OWNER)
    assert user.role == "clinic_owner" and user.active is False
    assert user.clinic_id.startswith("clinic-patiler-veteriner-") and user.clinic_id != "clinic-demo-a"
    assert container.clinic_names.get(user.clinic_id) == "Patiler Veteriner"
    clinics = client.get("/api/v1/admin/clinics", headers=_admin(client)).json()
    assert clinics[0]["clinic_id"] == user.clinic_id and clinics[0]["pending_owner"] == OWNER
    assert clinics[0]["name"] == "Patiler Veteriner" and clinics[0]["active_members"] == 0


def test_after_activation_the_owner_adds_staff_to_their_own_clinic(tmp_path: Path) -> None:
    client, container = _app(tmp_path)
    _signup(client)
    assert _verify(client, _token_from_outbox(container, OWNER)).status_code == 200
    admin = _admin(client)
    assert client.patch(f"/api/v1/admin/users/{OWNER}", json={"active": True}, headers=admin).status_code == 200
    login = client.post("/api/v1/auth/login", json={"email": OWNER, "password": GOOD_PASSWORD})
    assert login.status_code == 200, login.text
    owner = {"Authorization": f"Bearer {login.json()['access_token']}"}
    staff = client.post("/api/v1/clinic/staff", headers=owner, json={
        "email": "hekim@yeni-klinik.test", "role": "vet", "display_name": "Hekim", "password": GOOD_PASSWORD})
    assert staff.status_code == 201, staff.text
    clinic_id = container.workflow_store.get_user(OWNER).clinic_id
    assert staff.json()["clinic_id"] == clinic_id
    # The demo clinic's cases are not visible to the new clinic.
    assert client.get("/api/v1/cases", headers=owner).json() == []


def test_a_clinic_owner_must_name_the_clinic(tmp_path: Path) -> None:
    client, container = _app(tmp_path)
    res = _signup(client, clinic_name="   ")
    assert res.status_code == 422 and res.json()["detail"]["code"] == "clinic_name_required"
    assert container.workflow_store.get_user(OWNER) is None


def test_signing_up_never_joins_an_existing_clinic(tmp_path: Path) -> None:
    client, container = _app(tmp_path)
    _signup(client, clinic_name="clinic-demo-a")  # a name that looks like an id is just a name
    assert container.workflow_store.get_user(OWNER).clinic_id != "clinic-demo-a"
    res = client.post("/api/v1/auth/register", json={
        "email": "x@y.test", "password": GOOD_PASSWORD, "role": "clinic_owner", "clinic_name": "A", "clinic_id": "clinic-demo-a"})
    assert res.status_code == 422  # unknown field: the client never sends a clinic id
    assert client.post("/api/v1/auth/register", json={
        "email": "a@b.test", "password": GOOD_PASSWORD, "role": "admin"}).status_code == 422


def test_admin_clinic_list_is_admin_only(tmp_path: Path) -> None:
    client, _ = _app(tmp_path)
    vet = client.post("/api/v1/auth/login", json={"email": "vet@demo.local", "password": "demo1234"}).json()
    res = client.get("/api/v1/admin/clinics", headers={"Authorization": f"Bearer {vet['access_token']}"})
    assert res.status_code == 403
