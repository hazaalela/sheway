# SheWay

SheWay, kadınların şehir içindeki yolculuklarında güvenli noktaları bulmasına ve acil durumda destek almasına yardımcı olmayı amaçlayan bir web uygulamasıdır.

## Teknolojiler

- Arayüz: HTML, CSS ve JavaScript
- Sunucu: Node.js ve Express
- Veritabanı: Microsoft SQL Server
- SQL bağlantısı: `mssql` ve Windows tümleşik kimlik doğrulaması için `msnodesqlv8`
- E-posta: Nodemailer ile SMTP; yerel geliştirmede konsol taşıması
- Google girişi: Google Identity Services ve sunucuda ID token doğrulaması
- Harita, yakındaki yerler ve yürüyüş rotası: Leaflet, OpenStreetMap, bölgesel Overpass aynaları, Nominatim ve FOSSGIS yaya yönlendirme servisi
- Canlı yolculuk, zamanlı dikkat bildirimleri ve cihaz izinleri: Geolocation, DeviceMotion, Web Share ve Service Worker web API'leri

## Gereksinimler

- Node.js 22 veya üzeri
- Microsoft SQL Server Express ve `SQLEXPRESS` adlı çalışan örnek
- SQL Server için ODBC Driver 17

## Yerel kurulum

1. Proje klasöründe bağımlılıkları yükleyin:

   ```powershell
   npm install
   ```

2. SQL Server hizmetinin çalıştığını doğrulayın.

3. Veritabanını ve tabloları oluşturun:

   ```powershell
   sqlcmd -S '.\SQLEXPRESS' -E -i database\shewaydb.sql
   ```

   Betik, `SheWayDB` veritabanını ve uygulamanın dokuz temel tablosunu oluşturur. Var olan tabloları silmez.

4. Yerel bağlantı ayar dosyasını oluşturun:

   ```powershell
   Copy-Item .env.example .env
   ```

   `.env` varsayılan olarak `localhost\SQLEXPRESS`, `SheWayDB` ve Windows tümleşik kimlik doğrulamasını kullanır. `JWT_SECRET` satırındaki örnek değeri aşağıdaki komutla üreteceğiniz rastgele değerle değiştirin:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

   Bu dosya Git tarafından yok sayılır. Farklı bir SQL Server kullanıyorsanız `DB_SERVER`, `DB_NAME` ve `DB_ODBC_DRIVER` değerlerini güncelleyin.

   Yerel geliştirmede doğrulama ve şifre yenileme bağlantıları sunucu konsoluna yazılır (`EMAIL_TRANSPORT=console`). Gerçek e-posta göndermek için `EMAIL_TRANSPORT=smtp` seçip SMTP sunucu, port, TLS, kullanıcı, parola ve gönderen adresini yalnızca `.env` dosyasına girin. Üretimde konsol taşıması kullanılmaz.

   Google girişini etkinleştirmek için Google Cloud Console'dan bir Web OAuth Client ID oluşturun, `.env` dosyasındaki `GOOGLE_CLIENT_ID` değerini doldurun ve `http://localhost:3000` adresini yetkili JavaScript kaynağı olarak ekleyin. Client ID herkese açık olabilir; SMTP parolası ve JWT anahtarı gizli tutulmalıdır.

   Uygulamayı ayrı bir web adresi ve API sunucusuyla yayımlarsanız, tarayıcı adresini `.env` içindeki `FRONTEND_ORIGINS` listesine virgülle ayırarak ekleyin. Canlı yolculuk bağlantılarının başka cihazlarda açılabilmesi için uygulama herkese açık HTTPS adresinde çalışmalıdır; `localhost` bağlantısı paylaşılabilir değildir.

   Harita servisleri `.env.example` içindeki `NOMINATIM_BASE_URL`, `FOOT_ROUTING_BASE_URL`, `OVERPASS_EUROPE_BASE_URL` ve `OVERPASS_ASIA_BASE_URL` değerlerini varsayılan olarak kullanır. Varış yeri araması ve yakındaki yer sorgusu kullanıcı bu özellikleri başlattığında yapılır; çağrılar sıraya alınır ve yer sonuçları kısa süreli önbellekte tutulur. Bölgesel aynalar verilerini günde bir kez günceller; bu nedenle noktalar anlık güncelleme garantisi vermez.

5. Sunucuyu başlatın:

   ```powershell
   npm start
   ```

   Geliştirme arayüzünü VS Code Live Server ile `http://127.0.0.1:5500` veya `http://localhost:5500` üzerinden açarsanız, API istekleri yerel Node.js sunucusunun `3000` portuna yönlendirilir. Bu iki yerel kaynağa geliştirme CORS izni tanımlıdır. GitHub Pages statik yayın yapar; parola sıfırlama ve diğer API işlemleri için ayrıca çalışan bir backend gerekir.

6. API ve veritabanı bağlantısını kontrol edin:

   ```text
   http://localhost:3000/api/health
   ```

   Başarılı yanıtta `ok: true` ve `database.connected: true` görünür. Bağlantı başarısızsa uç nokta HTTP 503 döndürür.

7. Sunucu çalışırken kayıt/giriş doğrulamasını çalıştırın:

   ```powershell
   npm run smoke:auth
   ```

   Bu kontrol geçici bir test hesabı oluşturur, doğrulama, giriş ve parola yenileme akışlarını sınar, ardından hesabı siler.

   Arkadaşlık ve acil durum kişilerini sınamak için `npm run smoke:week2` komutunu çalıştırın. İki geçici hesap ve ilişkili kayıtlar işlem sonunda silinir.

## Veritabanı tabloları

- `users`: giriş hesabı ve parola özeti
- `profiles`: kullanıcı profili ve isteğe bağlı, paylaşım tercihi bulunan kan grubu
- `friendships`: arkadaşlık istekleri ve durumları
- `conversations`: bire bir sohbet kayıtları
- `messages`: sohbet mesajları
- `emergency_contacts`: kullanıcının acil durum kişileri
- `safe_locations`: kaynağı belirtilen kamusal noktalar ve doğrulanma bilgileri
- `emergency_alerts`: acil durum tetikleme kayıtları ve konumları
- `journey_shares`: süreli canlı yolculuk bağlantıları ve yalnızca güncel konum
- `risk_zones`: zaman aralığı tanımlanmış yönetici/kurum dikkat bölgeleri
- `user_reports`: zaman damgalı topluluk dikkat bildirimleri
- `sos_logs`: sallama, ses veya düğme ile oluşturulan SOS kayıtları
- `user_statuses`: süresi dolan güven çemberi durumları
- `notifications`: kullanıcı bildirimleri
- `auth_tokens`: e-posta doğrulama ve parola yenileme token özetleri
- `oauth_accounts`: Google hesap eşlemesi

## Mevcut API durumu

- `GET /api/health`, SQL Server'a gerçek bağlantıyı sınar.
- `POST /api/auth/register`, kullanıcıyı ve profilini oluşturur; parolayı bcrypt ile özetler ve e-posta doğrulaması ister.
- `POST /api/auth/login`, e-posta ve parolayı doğrular.
- `POST /api/auth/verify-email` ve `POST /api/auth/resend-verification`, e-posta adresini doğrular.
- `POST /api/auth/password/forgot` ve `/api/auth/password/reset`, süreli ve tek kullanımlık şifre yenileme bağlantısını yönetir.
- `POST /api/auth/google`, Google ID token'ını sunucuda doğrular.
- `POST /api/maps/route`, kullanıcının açıkça istediği varış yeri ve cihaz konumuyla yaya rotası hesaplar. Rota hesaplamasında koordinat ve varış yeri ilgili OpenStreetMap tabanlı servislere gönderilir; rotanın güvenli olduğunu garanti etmez.
- `POST /api/journeys`, açık kullanıcı eylemiyle 12 saate kadar süren, rastgele paylaşım tokenı kullanan canlı yolculuk başlatır. Yalnızca token özeti veritabanında tutulur. `PATCH /api/journeys/:id/location`, `PATCH /api/journeys/:id/check-in`, `DELETE /api/journeys/:id` ve `GET /api/journeys/share/:token` konum güncelleme, varış, paylaşımı durdurma ve uygulamasız izleme akışını sağlar. Check-in veya sona erme anında koordinat ve pil bilgisi silinir; eski yolculuk kayıtları 30 gün sonra temizlenir.
- `GET /api/maps/risk`, son 30 gündeki topluluk bildirimlerini saat dilimine ve saat yakınlığına göre ağırlıklandırır. Alan haritada yalnızca en az üç farklı hesaptan bildirim varsa gösterilir; bu bilgi güvenlik ölçümü veya garantisi değildir. Bildirimler 90 gün sonra silinir.
- `POST /api/reports`, aydınlatma, ıssızlık, yol tehlikesi gibi konum bildirimlerini kaydeder ve hesap başına saatte üç bildirimle sınırlar.
- `POST /api/sos/trigger`, düğme, sallama veya sesle oluşturulan SOS kayıtlarını `sos_logs` tablosuna yazar ve acil durum kişileriyle eşleştirilmiş SheWay hesaplarına bildirim oluşturur. Güncel konum alınırsa bağlantı ayrıca bildirilir. Acil servisi veya SMS'i otomatik aramaz.
- `PUT /api/friend-status` ve `GET /api/friend-statuses`, süresi dolan güven çemberi durumlarını yalnızca kabul edilmiş arkadaşlara gösterir. `GET /api/notifications` ve `POST /api/notifications/read`, uygulama içi bildirimleri listeler ve okundu işaretler.
- `GET /api/maps/places?latitude=...&longitude=...&radius=1200`, oturum açmış kullanıcı için hastane/klinik, karakol, eczane, cami ve işletme kayıtlarını bölgesel OpenStreetMap Overpass API'den getirir. Sorgu koordinatları SheWay sunucusu üzerinden servise iletilir; veritabanına yazılmaz. OSM kayıtlarının doğruluğu ve güncelliği garanti edilmez. İşletme saatleri doğrulanamıyorsa açık/kapalı durumu bilinmiyor gösterilir.
- `GET /api/auth/me`, etkin oturumu doğrular; `POST /api/auth/logout` oturum çerezini siler.
- `PUT /api/profile`, oturum açmış kullanıcının profilini ve isteğe bağlı kan grubu paylaşım tercihini günceller.
- `GET /dashboard.html`, geçerli oturum gerektirir.
- `GET /api/users/search`, oturum açmış kullanıcının kullanıcı adıyla kayıtlı hesapları arar.
- `/api/friendships` arkadaşlık isteği gönderme, listeleme, kabul/ret ve kaldırma işlemlerini sunar.
- `/api/emergency-contacts` kullanıcıya özel acil durum kişilerini ekler, listeler ve siler.
- `POST /api/emergency/trigger`, şu an isteği kalıcı olarak kaydetmez; yalnızca yanıt oluşturur.

Mesajlaşma geçmişi uygulama içinde saklanır; kullanıcıların cihazına anlık push bildirimi gönderilmez.

4. hafta için kontrollü işlev kontrolü `npm run check:week4` komutuyla çalıştırılır. Bu kontrol sahte API, konum ve mikrofon yanıtları kullanır. Socket.IO olaylarını geçici bir yerel bağlantıda doğrular. Gerçek SMS göndermez ve SQL kayıtlarını değiştirmez.

Acil durum kişisinin kartında kabul edilmiş bir SheWay arkadaşıyla hesap eşleştirmesi yapılabilir. Eşleştirme yapılmayan kişiler için Acil Destek ekranından SMS alıcısı seçilip mesaj taslağı açılır. SMS gönderimini cihazda kullanıcı onaylar.

Sunucu ile aynı adreste açılan panel, mesaj değişikliklerini Socket.IO üzerinden algılar ve sohbet listesini yeniler. Ayrı bir geliştirme adresinde veya bağlantı kesildiğinde panel açıkken liste 15 saniyede bir yenilenir. Acil Destek ekranındaki geçmiş bölümü son 30 SOS kaydının zamanını, tetikleme türünü ve durumunu gösterir.

## Web sürümünün cihaz sınırları

- Salla SOS, kullanıcı izin verip etkinleştirdikten sonra SheWay ekranı açıkken çalışabilir. Güç tuşu kombinasyonları ve kilitli ekran/arka plan tetiklemeleri web sayfasından alınamaz.
- Hesap makinesi görünümü yalnızca SheWay sayfasının içinde açılır; ana ekran uygulama simgesini veya tarayıcı adres çubuğunu değiştirmez.
- SMS yedeği cihazın mesaj uygulamasında taslak açar; kullanıcı mesajı kendisi gönderir. Projede Twilio bağlantısı yoktur ve web sayfası SMS'i otomatik gönderemez.
- Siren, Web Audio ile tarayıcı açıkken ses ve ekran üzerinde görsel uyarı üretir. Sistem sesini en yükseğe ayarlayamaz ve gerçek kamera flaşını kontrol etmez.
- Service Worker uygulama dosyalarını önbelleğe alır; son rota yalnızca açık tarayıcı oturumunda saklanır. OpenStreetMap'in [standart karo sunucusunda çevrimdışı kullanım yasaktır](https://operations.osmfoundation.org/policies/tiles/); bu nedenle karo indirme özelliği yoktur. Çevrimdışı harita için bu kullanıma izin veren sağlayıcı veya kendi karo sunucusu gerekir.
- Canlı konum ve pil izleme, tarayıcı arka plana alındığında askıya alınabilir. Pil seviyesi isteğe bağlıdır ve bazı cihazlarda tarayıcı API'si bulunmaz. Paylaşılan bağlantı yalnızca alıcının erişebildiği HTTPS alan adında çalışır.

## Yayınlama notu

GitHub Pages yalnızca statik ön yüzü sunar. Express API ve SQL Server kullanan özellikler için ayrıca erişilebilir bir sunucu ve güvenli veritabanı dağıtımı gerekir. Bu dağıtım henüz yapılmadı.
