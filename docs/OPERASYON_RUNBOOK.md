# Operasyon runbook'u

Canlı ortamı izleme, hata ayıklama, yedekleme ve geri yükleme. Ortam değişkenlerinin tamamı:
[backend/.env.example](../backend/.env.example).

## 0. Korumalı kurulumu ilk kez açma

Gerçek kullanıcıdan önce bir kez baştan sona deneyin. Demo kurulumunda giriş zorunlu değildir ve rol değiştirme
herkese açıktır; korumalı kurulumda ikisi de yoktur.

1. **Ayarlar.** `cp docker-compose.protected.example.yml docker-compose.protected.yml`. Kök `.env` dosyasına yazın
   (repoya girmez): `VETMIND_DB_PASSWORD`, `VETMIND_JWT_SECRET` (en az 32 karakter), `VETMIND_BLOB_KEY`,
   `VETMIND_MFA_ENCRYPTION_KEY` (ilk kullanıcıdan önce; üretme komutu örnek dosyada),
   `VETMIND_PUBLIC_BASE_URL` (postalardaki bağlantılar bu adresi kullanır; deneme bitene kadar `http://localhost:8080`) ve `VETMIND_SMTP_HOST`, `_PORT`,
   `_USERNAME`, `_PASSWORD`, `_FROM`. Posta bağlantısı şifrelidir (`VETMIND_SMTP_STARTTLS=1`, 587).
   Şimdilik `VETMIND_WEB_BIND=127.0.0.1` da yazın: site yalnız bu makineden açılır (7. adıma kadar).
   Yapay zekâ ayarı verilmezse taslaklar örnek metindir ve öyle işaretlenir; gerçek model için `VETMIND_LLM_PROVIDER`
   yanında sağlayıcının istediği model adı, anahtar ya da adres de gerekir (README §13), yoksa uygulama açılmaz.
   `VETMIND_BLOB_KEY` kaybolursa dosyalar bir daha açılmaz: yedekten ayrı, güvenli bir yerde de saklayın.
   Anahtar üretmek: `python -c "import base64,secrets;print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())"`.
2. **İlk yönetici.** Hazır hesap yoktur ve kayıt formu yönetici açmaz. `.env` içine geçici, uzun ve rastgele bir
   `VETMIND_API_KEY` yazın, kurulumu açın ve hesabı oluşturun:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.protected.yml up -d --build
   curl -X POST http://localhost:8080/api/v1/admin/users -H "X-API-Key: <anahtar>" \
     -H "Content-Type: application/json" \
     -d '{"email":"<yönetici e-postası>","password":"<geçici şifre>","role":"admin","must_change_password":true}'
   ```

   Sonra `VETMIND_API_KEY` satırını **silin** ve aynı `up -d` komutuyla yeniden açın: bu anahtar girişsiz tam yetkidir.
3. **Yönetici girişi.** İlk girişte iki adımlı doğrulama istenir. Yedek kodları saklayın.
4. **Kayıt (isteğe bağlı).** Kapalı gelir. Açmak için `docker-compose.protected.yml` içindeki
   `VETMIND_SELF_REGISTRATION: "0"` satırını `"1"` yapın (ikinci bir satır eklemeyin) ve kendi klinik kimliğinizle `VETMIND_SELF_REGISTRATION_OWNER_CLINIC` verin,
   sonra aynı `up -d` komutunu çalıştırın.
   Yeni veteriner önce postadaki bağlantıyla adresini doğrular, sonra yönetici klinik atayıp hesabı açar.
5. **Deneyin.** Kayıt ve doğrulama postası, "şifremi unuttum" postası, sentetik bir çalışmayı yükleme (ClamAV ilk
   açılışta imzaları indirir, o sırada yükleme 503 verir), uzman onayı ve veterinere giden "rapor hazır" postası.
   Postalarda hasta bilgisi bulunmaz.
6. **Yedek.** §5 ve §6'yı bir kez uygulayın; geri yükledikten sonra giriş yapıp bir vakayı açın.
7. **Dışarı açma.** `VETMIND_API_KEY` satırının silindiğini denetleyin ve önüne TLS (https) sunan bir vekil sunucu
   koyun. Vekil, ziyaretçinin adresini `X-Forwarded-For` başlığına eklemelidir (nginx: `$proxy_add_x_forwarded_for`).
   Sonra `.env` içinde şu üç değeri yazıp aynı `up -d` komutunu çalıştırın:
   - `VETMIND_PUBLIC_BASE_URL`: asıl https adresi.
   - `VETMIND_WEB_BIND`: vekil bu makinedeyse `127.0.0.1` kalsın; başka makinedeyse yalnız ona açık iç ağ adresi. 8080
     şifresizdir, internete açılmaz.
   - `VETMIND_TRUSTED_PROXY`: vekil bu makinedeyse `gateway`, başka makinedeyse vekilin IPv4 adresi. Verilmezse bütün
     kullanıcılar tek adresten geliyor görünür ve birinin yanlış şifre denemeleri herkesi bekletir.

   Denetleyin: siteyi başka bir bilgisayardan açın, sonra `docker compose -f docker-compose.yml -f docker-compose.protected.yml logs --tail 20 web`
   satırlarının başında o bilgisayarın adresi olmalı. Vekilin ya da Docker ağının adresi (172.… gibi) görünüyorsa
   ayar işlememiştir: `VETMIND_TRUSTED_PROXY` değerini ve vekilin eklediği başlığı düzeltip `up -d` ile yeniden deneyin.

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
- Korumalı kurulumda iki dosya birden verilir, geri yüklemede de:
  `COMPOSE_FILE=docker-compose.yml:docker-compose.protected.yml scripts/backup.sh …`
  (Windows'ta iki dosyanın arasına `:` yerine `;` yazılır ve bütün değer tırnağa alınır; yedek klasörünü `./yedek` gibi göreli verin.)
- Anahtarlar yedeğin içinde değildir, `.env` dosyasını ayrıca saklayın. `VETMIND_BLOB_KEY` olmadan geri yüklenen
  görüntüler açılmaz; `VETMIND_MFA_ENCRYPTION_KEY` (yoksa `VETMIND_JWT_SECRET`) olmadan iki adımlı giriş çalışmaz.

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
