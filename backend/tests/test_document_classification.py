"""Document classification follows explicit veterinary input, before analysis only."""
import pytest

from app.schemas.enums import CaseLifecycleStatus


def create_document_case(client, **hints):
    uploaded = client.post('/api/v1/documents/upload', data={
        'patient_name': 'Pisi', 'species': 'feline', **hints,
    }, files=[('files', ('note.txt', b'Synthetic clinical note', 'text/plain'))])
    assert uploaded.status_code == 201, uploaded.text
    confirmed = client.post(f"/api/v1/documents/ingestions/{uploaded.json()['ingest_id']}/confirm", json={})
    assert confirmed.status_code == 200, confirmed.text
    return confirmed.json()


def test_hints_persist_in_case_list_and_model_input(client, container):
    case = create_document_case(client, modality_hint='MR', anatomical_region_hint='THORACOLUMBAR')
    assert case['modality'] == 'MR'
    assert case['anatomical_region'] == 'THORACOLUMBAR'
    assert case['classification_source'] == 'veterinarian'
    listed = client.get('/api/v1/cases').json()
    row = next(c for c in listed if c['case_id'] == case['case_id'])
    assert row['anatomical_region'] == 'THORACOLUMBAR'
    assert case['model_input']['anatomical_region'] == 'THORACOLUMBAR'
    from app.llm.gateway import build_rag_filter
    filters = build_rag_filter(container.repo.get_case(case['case_id']))
    assert filters.allows(['SPINE_TL'], ['feline'])
    assert not filters.allows(['BRAIN'], ['feline'])
    assert not filters.allows(['THORAX'], ['feline'])


def test_unknown_can_be_classified_and_activity_recorded(client):
    case = create_document_case(client)
    assert case['anatomical_region'] == 'UNKNOWN'
    assert case['classification_source'] is None
    response = client.patch(f"/api/v1/cases/{case['case_id']}/classification", json={
        'modality': 'CT', 'anatomical_region': 'CERVICAL',
    })
    assert response.status_code == 200, response.text
    changed = response.json()
    assert changed['anatomical_region'] == 'CERVICAL'
    assert changed['classification_source'] == 'veterinarian'
    assert changed['activity'][-1]['kind'] == 'classification_updated'
    assert 'OTHER/UNKNOWN → CT/CERVICAL' in changed['activity'][-1]['detail']
    assert client.get(f"/api/v1/cases/{case['case_id']}").json()['modality'] == 'CT'


@pytest.mark.parametrize('state', ['analyzing', 'awaiting_review', 'approved'])
def test_cannot_change_classification_after_analysis(client, container, state):
    case = create_document_case(client)
    stored = container.repo.get_case(case['case_id'])
    stored.status = CaseLifecycleStatus(state)
    container.repo.save_case(stored)
    response = client.patch(f"/api/v1/cases/{case['case_id']}/classification", json={
        'modality': 'MR', 'anatomical_region': 'BRAIN',
    })
    assert response.status_code == 409
    assert container.repo.get_case(case['case_id']).anatomical_region.value == 'UNKNOWN'


def test_dicom_case_rejected(client, container):
    case = create_document_case(client)
    stored = container.repo.get_case(case['case_id'])
    stored.dicom_ingest_id = 'dicom-existing'
    container.repo.save_case(stored)
    assert client.patch(f"/api/v1/cases/{case['case_id']}/classification", json={
        'modality': 'MR', 'anatomical_region': 'BRAIN',
    }).status_code == 409


def test_invalid_classification_rejected(client):
    case = create_document_case(client)
    assert client.patch(f"/api/v1/cases/{case['case_id']}/classification", json={
        'modality': 'bogus', 'anatomical_region': 'BRAIN',
    }).status_code == 422


def test_other_clinic_and_expert_cannot_edit_classification(tmp_path):
    from test_b2b_transition import _client, _container, _hdr, _token
    container = _container(tmp_path)
    client = _client(container)
    vet = _hdr(_token(client, 'vet@demo.local'))
    expert = _hdr(_token(client, 'expert@demo.local'))
    uploaded = client.post('/api/v1/documents/upload', headers=vet,
        data={'patient_name': 'Pisi', 'species': 'feline'},
        files=[('files', ('note.txt', b'Synthetic note', 'text/plain'))])
    case = client.post(f"/api/v1/documents/ingestions/{uploaded.json()['ingest_id']}/confirm", headers=vet, json={}).json()
    url = f"/api/v1/cases/{case['case_id']}/classification"
    payload = {'modality': 'MR', 'anatomical_region': 'BRAIN'}
    assert client.patch(url, headers=expert, json=payload).status_code == 403
    stored = container.repo.get_case(case['case_id'])
    stored.clinic_id = 'another-clinic'
    stored.owner_subject = 'another-vet'
    container.repo.save_case(stored)
    assert client.patch(url, headers=vet, json=payload).status_code == 404


def test_unsupported_file_in_a_mixed_upload_is_reported_not_counted(client):
    """#304: only the supported document is stored and counted; the other is named back."""
    uploaded = client.post('/api/v1/documents/upload', data={'patient_name': 'Pisi', 'species': 'feline'}, files=[
        ('files', ('note.txt', b'Synthetic clinical note', 'text/plain')),
        ('files', ('blob.bin', bytes(range(256)) * 4, 'application/octet-stream')),
    ])
    assert uploaded.status_code == 201, uploaded.text
    body = uploaded.json()
    assert body['rejected_files'] == ['blob.bin']
    assert [d['filename'] for d in body['documents']] == ['note.txt'] and body['quarantined_file_count'] == 1
    case = client.post(f"/api/v1/documents/ingestions/{body['ingest_id']}/confirm", json={}).json()
    assert [d['filename'] for d in case['document_context']['documents']] == ['note.txt']
    assert 'Attached 1 document(s)' in case['clinical_history']


def test_clinical_document_type_is_kept_per_file(client):
    """#288: the vet's label (CT report, lab result) travels with the file, apart from its format."""
    uploaded = client.post('/api/v1/documents/upload', data={
        'patient_name': 'Pisi', 'species': 'feline', 'document_types': ['ct_report', ''],
    }, files=[
        ('files', ('bt.txt', b'Synthetic CT report', 'text/plain')),
        ('files', ('not.txt', b'Synthetic note', 'text/plain')),
    ])
    assert uploaded.status_code == 201, uploaded.text
    docs = uploaded.json()['documents']
    assert [(d['document_type'], d['content_kind']) for d in docs] == [('ct_report', 'text'), (None, 'text')]
    case = client.post(f"/api/v1/documents/ingestions/{uploaded.json()['ingest_id']}/confirm", json={}).json()
    again = client.get(f"/api/v1/cases/{case['case_id']}").json()
    assert [d['document_type'] for d in again['document_context']['documents']] == ['ct_report', None]

    bad = client.post('/api/v1/documents/upload', data={
        'patient_name': 'Pisi', 'species': 'feline', 'document_types': ['xray_poem'],
    }, files=[('files', ('a.txt', b'x', 'text/plain'))])
    assert bad.status_code == 422


def test_document_case_keeps_age_priority_and_structured_history(client):
    """#285: what the New Case form collected reaches the document case, as on the DICOM channel."""
    uploaded = client.post('/api/v1/documents/upload', data={'patient_name': 'Pisi', 'species': 'feline'},
                           files=[('files', ('not.txt', b'Synthetic note', 'text/plain'))])
    assert uploaded.status_code == 201, uploaded.text
    confirmed = client.post(f"/api/v1/documents/ingestions/{uploaded.json()['ingest_id']}/confirm", json={
        'patient_age_years': 4,
        'priority': 'stat',
        'clinical_history_structured': {'medications': 'Synthetic drug', 'complaint': 'Pleji'},
    })
    assert confirmed.status_code == 200, confirmed.text
    again = client.get(f"/api/v1/cases/{confirmed.json()['case_id']}").json()
    assert again['patient_age_years'] == 4
    assert again['priority'] == 'stat'
    assert again['clinical_history_structured']['medications'] == 'Synthetic drug'
    bad = client.post('/api/v1/documents/upload', data={'patient_name': 'Pisi', 'species': 'feline'},
                      files=[('files', ('a.txt', b'x', 'text/plain'))])
    refused = client.post(f"/api/v1/documents/ingestions/{bad.json()['ingest_id']}/confirm", json={'patient_age_years': -1})
    assert refused.status_code == 422
