from urllib.parse import unquote

import pytest
from starlette.responses import Response

from app.api.download_headers import attachment_header
from app.dicom.fixtures import brain_mri_study_files
from test_phase19_dicom_viewer import _client, _hdr, _token


@pytest.mark.parametrize('name', ['brain.dcm', 'beyin_şüpheli.dcm', 'ığ Ş MR.dcm', '猫.dcm'])
def test_header_encodes_unicode(name):
    header = attachment_header(name)
    header.encode('ascii')
    assert unquote(header.split("filename*=UTF-8''")[1]) == name
    assert Response(headers={'Content-Disposition': header}).status_code == 200


@pytest.mark.parametrize('name', ['../scan.dcm', r'C:\folder\scan.dcm', 'evil"\r\nX-Test: yes.dcm', '..', ''])
def test_header_sanitizes_paths_and_controls(name):
    header = attachment_header(name)
    assert '\r' not in header and '\n' not in header
    decoded = unquote(header.split("filename*=UTF-8''")[1])
    assert '/' not in decoded and '\\' not in decoded
    assert decoded not in ('', '.', '..')
    assert header.split(';')[1].count('"') == 2


def test_unicode_dicom_download_before_and_after_confirm(tmp_path):
    client = _client(tmp_path)
    headers = _hdr(_token(client, 'vet@demo.local'))
    data = brain_mri_study_files(1)[0][1]
    name = 'beyin_şüpheli ığ.dcm'
    upload = client.post('/api/v1/dicom/upload', headers=headers,
                         data={'patient_name': 'Scout', 'species': 'canine'},
                         files=[('files', (name, data, 'application/dicom'))])
    assert upload.status_code == 201, upload.text
    ingest = upload.json()['ingest_id']
    before = client.get(f'/api/v1/dicom/ingestions/{ingest}/files/0', headers=headers)
    confirmed = client.post(f'/api/v1/dicom/ingestions/{ingest}/confirm', headers=headers,
                            json={'accept_suggestion': True, 'patient_name': 'Scout'})
    assert confirmed.status_code == 200, confirmed.text
    case = confirmed.json()['case_id']
    after = client.get(f'/api/v1/cases/{case}/dicom/files/0', headers=headers)
    for response in (before, after):
        assert response.status_code == 200, response.text
        assert response.content == data
        assert unquote(response.headers['content-disposition'].split("filename*=UTF-8''")[1]) == name
