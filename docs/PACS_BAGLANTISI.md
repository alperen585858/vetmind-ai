# PACS / cihaz bağlantısı (DICOMweb STOW-RS)

Klinikteki PACS ya da görüntüleme cihazı çekimleri VetMind'a kendisi gönderebilir. Veteriner
hekim dosya yüklemez: çalışma ana sayfadaki **"PACS'tan gelen çalışmalar"** listesine düşer,
"Vaka aç" ile hasta bilgileri ve görüntüler hazır olarak yeni vaka formu açılır.

## Kurulum (klinik sahibi)

1. **Ayarlar → PACS bağlantısı → Bağlantı anahtarı oluştur.**
2. Gösterilen anahtarı kopyalayın. Anahtar yalnızca bir kez gösterilir; kaybolursa yenisini oluşturun
   (eskisi hemen geçersiz olur).
3. PACS'ta **gönderim adresini** DICOMweb sunucusu olarak ekleyin:
   `https://<alan-adı>/api/v1/dicomweb`
   - Kimlik doğrulama: `Authorization: Bearer <anahtar>` **ya da** HTTP Basic (kullanıcı adı
     önemsiz, şifre = anahtar).

Adres `VETMIND_PUBLIC_BASE_URL` ayarından üretilir; üretimde bunun dışarıdan erişilen adres
olduğundan emin olun.

### Orthanc örneği

Orthanc'ın DicomWeb eklentisinde (`orthanc.json`):

```json
{
  "DicomWeb": {
    "Servers": {
      "vetmind": {
        "Url": "https://<alan-adı>/api/v1/dicomweb/",
        "Username": "vetmind",
        "Password": "<anahtar>",
        "HasDelete": false
      }
    }
  }
}
```

Sonra Orthanc arayüzünde çalışmayı seçip **Send to DICOMweb server → vetmind** ile gönderin ya da
Lua/otomatik yönlendirme kuralı ile her yeni çalışmayı gönderin.

Elle deneme (`curl`):

```bash
curl -X POST "https://<alan-adı>/api/v1/dicomweb/studies" \
  -H "Authorization: Bearer <anahtar>" \
  -H 'Content-Type: multipart/related; type="application/dicom"; boundary=xyz' \
  --data-binary @govde.mime
```

## Çalışıyor mu? Nasıl anlarım

- **Veteriner:** menüde **PACS'tan Gelenler**. Sayfanın üstünde "Bağlantı açık / kurulmadı" ve
  **son gönderim zamanı** yazar. Bekleyen çalışma sayısı menüde rozet olarak görünür.
- **Klinik sahibi:** Ayarlar → PACS bağlantısı kartında aynı durum ve "Son gönderim" zamanı.
- PACS bir çalışma gönderdikten sonra "Son gönderim" güncellenmiyorsa adres veya anahtar yanlıştır.
  Denetim kaydında (Güvenlik / Audit) `pacs.stow` olaylarına bakın: geçersiz anahtar DENIED görünür.

## Kime gelir

Çalışmalar **kliniğin veterinerlerine** gelir, radyoloğa değil. Veteriner şikâyeti ve muayene
bulgularını ekleyip vakayı gönderir; radyolog vakayı bu bilgilerle birlikte iş listesinde görür.

## Nasıl çalışır

- `POST /api/v1/dicomweb/studies` (ve `/studies/{StudyInstanceUID}`) standart STOW-RS isteğidir.
  Yanıt `application/dicom+json`: `00081199` kaydedilen, `00081198` reddedilen örnekler.
  Durum kodları: hepsi kaydedildi `200`, bir kısmı `202`, hiçbiri `409`.
- Anahtar istek gövdesi okunmadan önce kontrol edilir; geçersiz anahtar `401` döner ve denetim
  kaydına `pacs.stow` (DENIED) yazılır.
- Örnekler StudyInstanceUID'ye göre gruplanır. Aynı çalışma 24 saat içinde parça parça gelirse
  (PACS'lar büyük serileri böler, hata sonrası yeniden dener) tek kayıtta birleşir; aynı
  SOPInstanceUID ikinci kez sayılmaz.
- Hasta adı DICOM'daki `SAHİP^HAYVAN` biçiminden hayvanın adı olarak alınır; tür ve ırk
  `PatientSpeciesDescription` / `PatientBreedDescription` alanlarından okunur.
- Dosya sayısı ve boyut sınırları tarayıcıdan yüklemeyle aynıdır.
- Liste: vaka oluşturulan (onaylanan) ya da "Listeden kaldır" denen çalışmalar listeden çıkar.
  Kaldırmak görüntüleri silmez.

## Yetkiler

| İşlem | Kim |
|---|---|
| Anahtar oluşturma / yenileme / kapatma | Klinik sahibi, yönetici (klinikte çalışan veteriner değil) |
| Gelen çalışmaları görme, açma, listeden kaldırma | Kliniğin veterinerleri |
| Çalışma gönderme | Anahtarı olan PACS (kullanıcı oturumu yok) |

Anahtar veritabanında yalnızca SHA-256 özeti olarak saklanır.
