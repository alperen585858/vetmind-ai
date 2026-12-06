# Operasyon runbook'u

Canlı ortamı izleme, hata ayıklama, yedekleme ve geri yükleme. Ortam değişkenlerinin tamamı:
[backend/.env.example](../backend/.env.example).

## 1. Bir hata bildirildiğinde

1. Kullanıcıdan hata mesajındaki **istek numarasını** isteyin (ör. `İstek no: 3f9a1c2b7d4e`). Sunucu hatalarında
   (5xx) arayüz bu numarayı mesajın sonuna ekler. Her API yanıtında `X-Request-ID` başlığında da bulunur.
2. Loglarda arayın. Numara tam kimliğin ilk 12 karakteridir:
   ```bash
   docker compose logs api | grep 3f9a1c2b7d4e
   ```
   JSON logda (`VETMIND_LOG_FORMAT=json`) her satırın `request_id` alanı vardır. O isteğin erişim satırı
   (`vetmind.access`) ve isteğin çalıştığı sürede yazılan tüm satırlar aynı numarayı taşır.
3. Sentry açıksa (`VETMIND_SENTRY_DSN`) hata orada `request_id` etiketiyle görünür.

nginx ya da yük dengeleyici kendi `X-Request-ID` değerini gönderirse (8–64 karakter, harf/rakam/`.-_`) aynı
numara kullanılır; böylece proxy logu ile uygulama logu eşleşir.

## 2. Loglar

| Ayar | Değer |
|------|-------|
| `VETMIND_LOG_FORMAT` | `text` (yerel geliştirme) veya `json` (canlı ortam, log toplayıcı) |
| `VETMIND_LOG_LEVEL` | `INFO` varsayılan; `DEBUG` sağlık kontrolü ve `/metrics` isteklerini de yazar |

Erişim satırı yalnızca yolu yazar, sorgu dizesini (`?token=…`) yazmaz. İstek gövdesi loglanmaz.

## 3. Hata takibi (Sentry)

`VETMIND_SENTRY_DSN` boşsa kapalıdır. Açıkken gönderilmeyenler: istek gövdesi, çerezler, `Authorization` /
`Cookie` başlıkları, sorgu dizesi, kullanıcı bilgisi, yerel değişkenler, LLM giriş/çıkışları.
Sürüm `vetmind@<sürüm>` olarak etiketlenir, ortam `VETMIND_SENTRY_ENVIRONMENT` (yoksa dağıtım modu).

## 4. Metrikler (Prometheus)

`VETMIND_METRICS_ENABLED=1` ile `GET /metrics` açılır. `/api` altında olmadığı için nginx proxy'si bu adresi
dışarı açmaz. Prometheus API konteynerine iç ağdan (`api:8000/metrics`) erişir. Korumalı modda
`VETMIND_METRICS_TOKEN` zorunludur; Prometheus `Authorization: Bearer <token>` gönderir.

| Metrik | Ne gösterir |
|--------|-------------|
| `vetmind_http_requests_total{method,route,status}` | Rota şablonu (`/api/v1/cases/{case_id}`) ve durum sınıfına (`2xx`, `5xx`) göre istek sayısı |
| `vetmind_http_request_duration_seconds` | Rota bazında süre dağılımı |
| `vetmind_unhandled_exceptions_total` | Yakalanmamış hata sayısı |
| `vetmind_build_info{version}` | Çalışan sürüm |

Önerilen alarmlar: 5 dakikada `5xx` oranı > %2; `vetmind_unhandled_exceptions_total` artışı;
`/api/v1/cases` p95 süresi > 2 sn.

## 5. Yedekleme

Docker compose kurulumunda iki şey yedeklenir: PostgreSQL (vakalar, kullanıcılar, raporlar, audit) ve backend'in
`/app/data` klasörü (karantinadaki DICOM dosyaları, geri bildirim, dersler). ChromaDB yedeklenmez: bilgi bankasından
yeniden indekslenir.

```bash
scripts/backup.sh /yedek/klasoru
```

- Her çalıştırma `vetmind-backup-<tarih>` klasörü oluşturur: `db.dump`, `data.tar.gz`, `MANIFEST.txt`, `SHA256SUMS`.
  Betik, döküm dosyasının okunabildiğini (`pg_restore --list`) ve arşivin açılabildiğini kontrol eder.
- `BACKUP_GPG_RECIPIENT=<anahtar>`: dosyalar GPG ile şifrelenir, şifresiz kopya silinir. **Yedekler hasta verisi
  içerir; makine dışına yalnızca şifreli çıkarın.**
- `BACKUP_KEEP_DAYS=30`: 30 günden eski yedek klasörleri silinir (yalnızca bu betiğin oluşturdukları).
- `BACKUP_S3_URI=s3://kova/vetmind`: yedek klasörü AWS CLI ile S3'e de kopyalanır. MinIO, Cloudflare R2 gibi S3
  uyumlu depolar `AWS_ENDPOINT_URL` ile çalışır. Şifreleme (`BACKUP_GPG_RECIPIENT`) zorunludur; şifresiz yedek
  makineden çıkmaz. Kovada sürümleme (versioning) ve yaşam döngüsü kuralı (ör. 90 gün) açın. Yerel kopyalar
  `BACKUP_KEEP_DAYS` ile, S3 kopyaları kovanın kuralıyla silinir.

> Canlı dosyalar (DICOM karantinası) hâlâ sunucunun diskinde durur (ISS-ING-04). Sunucu kaybolursa son yedekten
> geri dönülür; bu yüzden yedeği hem şifreli hem makine dışında tutmak önemlidir.
- Korumalı kurulumda: `COMPOSE_FILE=docker-compose.protected.yml scripts/backup.sh …`

Önerilen zamanlama (cron, her gece 03:00):
```
0 3 * * * cd /srv/vetmind && BACKUP_GPG_RECIPIENT=ops@klinik BACKUP_KEEP_DAYS=30 scripts/backup.sh /yedek >> /var/log/vetmind-backup.log 2>&1
```

## 6. Geri yükleme

```bash
scripts/restore.sh /yedek/klasoru/vetmind-backup-20261206T030000Z
```

Betik sağlamaları kontrol eder, `evet` yazılmasını bekler, backend'i durdurur, veritabanını ve `/app/data`
içeriğini yedekle **değiştirir**, backend'i yeniden başlatır. Sonra bilgi bankasını yönetim panelinden yeniden
indeksleyin.

**Yedeği ayda bir deneyin.** Hiç geri yüklenmemiş yedek, çalıştığı bilinmeyen yedektir. Ayrı bir test
makinesinde `docker compose up -d` → `scripts/restore.sh <son yedek>` → giriş yapıp bir vakayı açın.
