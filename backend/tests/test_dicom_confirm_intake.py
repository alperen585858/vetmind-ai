from test_phase19_dicom_viewer import _client, _hdr, _token


def test_confirm_preserves_latest_patient_and_clinical_fields(tmp_path):
    client = _client(tmp_path)
    headers = _hdr(_token(client, 'vet@demo.local'))
    upload = client.post('/api/v1/dicom/demo/brain_mri', headers=headers,
                         data={'patient_name': 'Before', 'species': 'canine', 'breed': 'Before breed'})
    assert upload.status_code == 201, upload.text
    ingest = upload.json()['ingest_id']
    clinical = {'sex': 'Dişi', 'weight_kg': 12, 'neutered': True, 'medications': 'Test medication',
                'complaint': 'Test', 'neuro_exam': {'gait': 'Pleji', 'deepPain': 'Yok'}}
    response = client.post(f'/api/v1/dicom/ingestions/{ingest}/confirm', headers=headers, json={
        'accept_suggestion': True, 'patient_name': 'After', 'species': 'feline', 'breed': '',
        'patient_age_years': 7, 'priority': 'stat', 'clinical_history_structured': clinical,
    })
    assert response.status_code == 200, response.text
    saved = response.json()
    reread = client.get(f"/api/v1/cases/{saved['case_id']}", headers=headers)
    assert reread.status_code == 200, reread.text
    for record in [saved, reread.json()]:
        assert record['species'] == 'feline'
        assert record['breed'] == ''
        assert record['patient_name'] == 'After'
        assert record['patient_age_years'] == 7
        assert record['priority'] == 'stat'
        for key, value in clinical.items():
            assert record['clinical_history_structured'][key] == value


def test_legacy_confirm_retains_ingestion_demographics(tmp_path):
    client = _client(tmp_path)
    headers = _hdr(_token(client, 'vet@demo.local'))
    upload = client.post('/api/v1/dicom/demo/brain_mri', headers=headers,
                         data={'patient_name': 'Before', 'species': 'canine', 'breed': 'Before breed'})
    ingest = upload.json()['ingest_id']
    response = client.post(f'/api/v1/dicom/ingestions/{ingest}/confirm', headers=headers,
                          json={'accept_suggestion': True})
    assert response.status_code == 200, response.text
    assert response.json()['breed'] == 'Before breed'
    assert response.json()['species'] == 'canine'
