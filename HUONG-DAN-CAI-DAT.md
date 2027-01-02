# Đánh dấu PDF v2 – Hướng dẫn cài đặt và sử dụng

App dạng PWA: cài từ trình duyệt lên màn hình chính, chạy như app thường, dùng được khi không có mạng.
Toàn bộ bản vẽ, ghi chú và ảnh **lưu ngay trong điện thoại**. Dự án cá nhân không gửi lên máy chủ nào; dự án nhóm (từ bản 2.6)
được đồng bộ qua Firebase của chủ app.

## Cài đặt / cập nhật

1. Vào repo GitHub → **Add file → Upload files** → **choose your files** → mở thư mục `danh-dau-pdf`,
   nhấn **Ctrl + A** để chọn **tất cả file** (bản 2.20.0: 26 file – không kèm `firebase-config.js`, file cấu hình đã có trên GitHub giữ nguyên) (không có thư mục con) → **Open** → **Commit changes**.
2. Lần đầu: vào **Settings → Pages** → Branch `main`, thư mục `/ (root)` → **Save**.
3. Mở địa chỉ `https://<tài-khoản>.github.io/<tên-repo>/` trên điện thoại:
   - **Android (Chrome):** bấm **Cài đặt** hoặc menu ⋮ → **Cài đặt ứng dụng**.
   - **iPhone (Safari):** **Chia sẻ** → **Thêm vào MH chính**.
4. Khi cập nhật: upload đè file và **tăng `VERSION` trong `sw.js`**. Đóng hẳn app rồi mở lại để nhận bản mới.
   Dữ liệu bản 1.x **tự chuyển** sang cấu trúc mới: mỗi bản vẽ cũ thành một dự án, các điểm cũ thành loại *Vướng mắc*.

## Cấu trúc: Dự án → Bản vẽ → Điểm ghi nhận

- **Dự án** khai báo một lần: tên, mã dự án, chủ đầu tư, địa điểm, kính gửi mặc định, đơn vị lập (tên công ty, logo,
  người lập), các bên ký xác nhận, tiền tố và số báo cáo tiếp theo (tự tăng).
- Mỗi dự án có nhiều **bản vẽ PDF** (chọn nhiều file một lúc).
- **Đánh số liên tục theo loại trong toàn dự án**: VM-01, VM-02, PS-01…

## 8 loại ghi nhận – ký hiệu theo loại, màu theo trạng thái

| Loại | Mã | Ký hiệu | Trạng thái |
|---|---|---|---|
| Vướng mắc | VM | Tròn | Mới ghi nhận → Đã gửi → Đã phản hồi → Đã đóng |
| Phát sinh | PS | Thoi | Ghi nhận → Đã trình → Đã duyệt / Từ chối |
| Thay đổi thiết kế | TĐ | Tam giác | Cần xử lý → Đang xử lý → Đã xong |
| Lỗi / khiếm khuyết | KK | Vuông | như trên |
| An toàn | AT | Bát giác | như trên |
| Nghiệm thu | NT | Tròn kép | như trên |
| Hiện trạng | HT | Lục giác | như trên |
| Ghi chú | GC | Vuông bo góc | như trên |

Màu: đỏ = mới / cần xử lý · cam = đang xử lý / đã gửi / đã trình · xanh dương = đã phản hồi · xanh lá = xong / đã duyệt / đã đóng · xám = từ chối.

Trường riêng theo loại: Vướng mắc (đề xuất xử lý, phản hồi của các bên), Phát sinh (căn cứ / lý do),
Thay đổi (căn cứ văn bản, chỉ thị), Lỗi (yêu cầu khắc phục), An toàn (biện pháp khắc phục).

## Kiểu đánh dấu

Bấm **Đánh dấu** → chọn **loại** và **kiểu**:
- **Điểm**: chạm vào vị trí.
- **Vùng / Vùng mây**: kéo 1 ngón để khoanh vùng (2 ngón vẫn để zoom).
- **Mũi tên**: kéo từ chỗ đặt ký hiệu đến vị trí cần chỉ.
- **Dấu tick ✓** (từ 2.7): tick vào ô bảng theo dõi trên bản vẽ. Lần đầu **kéo** cho vừa ô; các lần sau chỉ cần **chạm**, app dùng lại cỡ vừa kéo.

Trong thẻ chi tiết: đổi loại (mã tự cấp lại), đổi trạng thái, *Di chuyển* (điểm, dấu tick) hoặc *Vẽ lại* (vùng, mũi tên).

## Bộ lọc

Nút phễu ở thanh dưới, trong Danh sách hoặc Bảng quản lý: lọc theo **loại** (chọn nhiều), **trạng thái** (chưa xong / đã xong),
**bước trạng thái** cụ thể (chọn nhiều), **hạn xử lý** (quá hạn / đến hạn trong 7 ngày / chưa đặt hạn), **phụ trách** (chọn nhiều, có *Chưa giao phụ trách*),
**người tạo**, **thời gian** (theo *Ngày tạo* hoặc *Lần cập nhật gần nhất*: hôm nay / hôm qua / 7 ngày / 30 ngày / chọn ngày), **báo cáo** (chưa xuất / đã xuất / theo số báo cáo), **ảnh** (có / chưa có).
Áp dụng cho ký hiệu trên bản vẽ, danh sách, Bảng quản lý và nút xuất nhanh bản vẽ.

## Báo cáo PDF gửi các bên

Trang dự án → **Lập báo cáo** (hoặc từ menu bản vẽ / Danh sách):
- Chọn **loại**, **trạng thái**, **bản vẽ**. Tiêu đề tự đổi theo loại (VD chỉ chọn Phát sinh → "Báo cáo ghi nhận phát sinh").
- Số báo cáo lấy tự động từ dự án và **tự tăng** sau mỗi lần lập.
- Nội dung: trang bìa (logo, đơn vị lập, thông tin dự án, kính gửi, thống kê theo loại), tóm tắt / kiến nghị,
  bảng tổng hợp nhóm theo loại, ô ký xác nhận các bên,
  **Phụ lục 1** bản vẽ gốc có ký hiệu vector và chú giải, **Phụ lục 2** chi tiết từng điểm kèm ảnh trích vị trí và ảnh hiện trường.
- Chữ tiếng Việt thật (tìm kiếm, copy được), đánh số trang, chia sẻ thẳng qua Zalo / Email.

## Chia sẻ / lưu báo cáo

- Tạo xong báo cáo, bấm **Chia sẻ…** để gửi thẳng sang Zalo, Email, Messenger, Google Drive, OneDrive…
  - **iPhone**: trong bảng chia sẻ chọn **“Lưu vào Tệp”** để lưu file trên máy.
  - **Android**: bấm **Lưu về máy** → file nằm trong thư mục **Tải xuống (Download)**.
  - **Máy tính**: **Lưu về máy** mở hộp thoại chọn thư mục lưu.
- Mọi báo cáo đã tạo được giữ trong mục **Báo cáo đã xuất** ở trang dự án: bấm **Chia sẻ** để gửi lại bất cứ lúc nào,
  không cần tạo lại. Bấm ⋮ để lưu về máy hoặc xóa.
- Tên file không dấu (VD `BaoCao_VG_BC-01_VG-01_13-11-2026.pdf`) để mọi ứng dụng nhận đúng.

## Sao lưu

Menu dự án → **Sao lưu dự án (.pmk)**: gồm toàn bộ bản vẽ, điểm và ảnh. Mở app trên máy khác → **Khôi phục**.
Gỡ app hoặc xóa dữ liệu trình duyệt sẽ mất dữ liệu, nên sao lưu định kỳ. Đọc được cả file .pmk của bản cũ.

## Ngôn ngữ (từ bản 2.4)
- Bấm nút **🌐 VI / EN / 中文** ở góc trên màn hình chính để đổi giao diện: Tiếng Việt, English, 简体中文. App tải lại để áp dụng.
- Khi lập báo cáo PDF có mục **Ngôn ngữ báo cáo** – có thể dùng app tiếng Việt nhưng xuất báo cáo tiếng Anh hoặc tiếng Trung.
- Nội dung tự nhập (tiêu đề, ghi chú, tên dự án…) giữ nguyên như đã gõ; gõ tiếng Trung vẫn hiển thị đúng trong báo cáo.
- Phông chữ tiếng Trung (2 file NotoSansSC) chỉ tải khi cần, lần đầu xuất báo cáo tiếng Trung cần có mạng.

## Có gì mới trong bản 2.5
- **Bảo vệ dữ liệu:** app xin trình duyệt giữ dữ liệu lâu dài. Cuối màn hình chính hiện "✓ Dữ liệu được bảo vệ" hoặc cảnh báo kèm cách khắc phục.
- **Nhắc sao lưu:** dự án có điểm mới/sửa mà lâu chưa sao lưu sẽ hiện nhắc (ở danh sách dự án và đầu màn hình dự án). Bấm "Sao lưu ngay" → chia sẻ/lưu file .pmk là app ghi nhận đã sao lưu.
- **Khóa "Đánh số lại"** khi dự án đã xuất báo cáo, để mã điểm không lệch với báo cáo đã gửi.
- **Chú thích ảnh:** mở ảnh → gõ chú thích ở dưới; chú thích in dưới ảnh trong Phụ lục 2.
- **Vẽ lên ảnh:** mở ảnh → nút bút ✎ → khoanh, mũi tên, khung, bút tự do, chữ; 4 màu; hoàn tác. Ảnh gốc vẫn được giữ, có nút "Ảnh gốc" để khôi phục.
- **Sắp xếp danh sách:** theo loại/mã, hạn xử lý (quá hạn lên đầu), chưa xong lên đầu, mới cập nhật, mới tạo.
- **Xuất Excel thật (.xlsx):** tiêu đề tô màu, trạng thái tô màu, ngày tháng đúng định dạng, có lọc sẵn, cố định dòng tiêu đề, thêm sheet Tổng hợp.

## Có gì mới trong bản 2.6 – Làm việc nhóm

- Đăng nhập bằng tài khoản Google; người quản lý mời thành viên bằng email với 4 mức quyền:
  **Quản lý**, **Biên tập**, **Đóng góp** (chỉ sửa điểm của mình), **Chỉ xem**.
- Mọi người cùng đánh dấu trên một dự án; mất mạng vẫn làm việc, có mạng tự đồng bộ.
- Mã điểm do máy chủ cấp nên không trùng; điểm tạo lúc mất mạng tạm hiện `VM-?`.
- Mỗi ngày có thay đổi, app tự lưu một phiên bản (giữ 90 ngày); người quản lý khôi phục cả dự án về một ngày.
- Bộ lọc thêm mục **Người tạo**; file Excel thêm cột “Người tạo”.
- Cần cài đặt máy chủ Firebase một lần: xem `HUONG-DAN-LAM-VIEC-NHOM.md` trong bộ cài làm việc nhóm.
  Chưa cài thì app chạy như bản cá nhân. File `firebase-config.js` chỉ tải lên GitHub một lần.

## Có gì mới trong bản 2.6.1
- **Mở link trong Zalo / Facebook / Messenger**: app tự nhận ra và hiện hướng dẫn **Mở bằng Chrome/Safari** (nút mở thẳng Chrome trên Android, nút Copy link) thay vì để trang đăng nhập trắng màn hình.
- Bỏ cách đăng nhập "chuyển trang" (luôn lỗi khi app chạy trên GitHub Pages); dưới nút Đăng nhập có thêm **Không đăng nhập được?**.
- Lỗi tải bản vẽ/ảnh từ máy chủ và lỗi đăng nhập được báo bằng câu dễ hiểu (VI/EN/ZH) kèm cách xử lý, không còn câu tiếng Anh kỹ thuật.
- Lời mời gửi qua Zalo ghi rõ: copy link, mở bằng Chrome (Android) hoặc Safari (iPhone).

## Có gì mới trong bản 2.7.0
- **Chọn nhiều bản vẽ**: ở màn hình dự án bấm **Chọn** (cạnh tiêu đề *Bản vẽ*) → chạm các bản vẽ → **Báo cáo** (chỉ các bản vẽ đã chọn), **Nhân bản**, **Sao chép…**.
- **Nhân bản bản vẽ** trong dự án và **Sao chép sang dự án khác** (cả dự án mới tạo ngay trong hộp chọn): chọn *Chỉ bản vẽ* hoặc *Bản vẽ + toàn bộ điểm đánh dấu*, kèm ảnh hay không, có thể *đặt lại trạng thái về ban đầu* để làm bản theo dõi mới. Mã điểm được đánh số tiếp theo trong dự án đích. Menu ⋮ của từng bản vẽ cũng có các lệnh này.
- **Thống kê ghi nhận**: bấm vào một ô (VD *Nghiệm thu*) → danh sách các điểm loại đó trong toàn dự án, chia theo bản vẽ; bấm một điểm để mở bản vẽ tại điểm đó. Nút **Bộ lọc** của khu thống kê lọc thêm theo **bản vẽ**; thống kê, danh sách và *Lập báo cáo* đi theo bộ lọc.
- **Dấu tick ✓**: kiểu đánh dấu mới (xem mục *Kiểu đánh dấu*). Mỗi dấu tick là một điểm ghi nhận đầy đủ (mã, ảnh, trạng thái); trên bản vẽ và báo cáo hiện dấu ✓ kèm số nhỏ ở góc.
- **Trên laptop**: hàng chọn loại ghi nhận trong thẻ chi tiết và thanh công cụ **kéo ngang bằng chuột** hoặc **lăn chuột** để xem đủ 8 loại.
- Dự án nhóm: mọi thành viên nên mở lại app để nhận bản 2.7.0 (bản cũ chưa hiểu dấu tick, sẽ hiện nó như một điểm thường).

## Có gì mới trong bản 2.20.0 – Bước thi công “Nếu có”
- Menu ⋮ → **Công tác thi công**: mỗi bước có ô **Nếu có**. Tick ô này cho bước không phải lúc nào cũng làm (VD: *Sửa khung*), rồi bấm **Lưu**. Thứ tự các bước giữ nguyên. Dự án nhóm: chỉ **Quản lý** khai báo được.
- Trong thẻ điểm, khi các bước trước đã xong, bước “Nếu có” hiện cùng lúc với bước kế tiếp:
  - Có làm: bấm **Có làm** (ghi cho đội phụ trách) hoặc **▸** để chọn **đội khác** đã làm.
  - Không làm: bỏ qua, bấm *Xong bước này* ở bước sau. App không tự tick bước “Nếu có” nữa.
  - Tick bổ sung được cả khi điểm đã xong. Bỏ tick bước “Nếu có” không làm mất các bước sau.
- Bước “Nếu có” **không tính vào tiến độ**: công tác 6 bước có 1 bước “Nếu có” thì đủ là **5/5**.
- Bộ lọc theo công tác: chọn **Có làm “Sửa khung”** để xem đúng các vị trí có sửa.
- Tick nhanh, Bảng quản lý, Excel, báo cáo PDF đi theo cách tính mới.
- Các tick “Sửa khung” đã có từ trước được giữ nguyên. Vị trí nào thực tế không sửa thì mở thẻ điểm và bỏ tick riêng bước đó.
- Mọi máy trong dự án nhóm nên cập nhật: máy còn chạy bản cũ vẫn tự tick bước “Nếu có”, và nếu Quản lý lưu danh sách công tác bằng bản cũ thì dấu “Nếu có” bị mất.
- Bản này gồm đủ các thay đổi của bản 2.19.0. Luật Firebase không đổi.

## Có gì mới trong bản 2.19.0 – Sắp xếp thứ tự bản vẽ
- Màn hình dự án, mục **Bản vẽ** có nút **Sắp xếp** (hiện khi dự án có từ 2 bản vẽ). Có 4 kiểu:
  - **Theo tên (A–Z)**: số trong tên xếp theo giá trị, *Tầng 2* đứng trước *Tầng 10*.
  - **Thêm trước ở trên**: như các bản cũ, là kiểu mặc định.
  - **Mới thêm ở trên**.
  - **Tự sắp xếp**: kéo nút **≡** hoặc bấm **↑ ↓**. Nút *Xếp lại theo tên* lấy thứ tự theo tên làm gốc rồi chỉnh tiếp. Bản vẽ thêm sau nằm ở cuối.
- Dự án có nhóm bản vẽ: xếp trong từng nhóm. Thứ tự các nhóm vẫn đổi ở nút **Nhóm**.
- Thứ tự này dùng chung cho danh sách bản vẽ, Bảng quản lý, Bộ lọc, báo cáo PDF và Excel.
- Dự án nhóm: chỉ **Quản lý** đổi được, cả nhóm thấy cùng một thứ tự. Máy còn chạy bản cũ vẫn thấy thứ tự theo ngày thêm cho tới khi cập nhật.
- Bản này gồm đủ các thay đổi của bản 2.18.0. Luật Firebase không đổi.

## Có gì mới trong bản 2.18.0 – Tìm tên bản vẽ
- Màn hình dự án, mục **Bản vẽ** có ô **“Tìm tên bản vẽ…”** (hiện khi dự án có từ 2 bản vẽ). Gõ tới đâu lọc tới đó.
- Không cần gõ dấu, chữ hoa hay dấu gạch: `tang 1` ra *Mặt bằng tầng 1*, `a101` ra *A-101*. Gõ nhiều từ thì tên phải có đủ các từ, thứ tự nào cũng được.
- Nhóm đang thu gọn tự mở khi có bản vẽ khớp; xóa ô tìm thì trở lại như cũ.
- Khi đang **Chọn** nhiều bản vẽ, *Chọn tất cả* chỉ chọn các bản vẽ đang hiện; bản vẽ đã chọn trước đó vẫn được giữ.
- Mở bản vẽ rồi quay lại thì chữ đang tìm vẫn còn; thoát dự án hoặc thêm bản vẽ mới thì ô tìm được xóa.
- Bản này gồm đủ các thay đổi của bản 2.17.0 và 2.17.1. Luật Firebase không đổi.

## Có gì mới trong bản 2.17.1 – Tô xanh bước đã xong trong báo cáo
- **Báo cáo PDF**, phụ lục chi tiết, điểm *Hiện trạng*: bước thi công **đã xong** in chữ **xanh lá**; bước *chưa làm* giữ màu cũ.
- Bản này gồm đủ các thay đổi của bản 2.17.0 bên dưới. Báo cáo đã xuất trước đó không tự đổi màu, muốn có màu thì xuất lại.

## Có gì mới trong bản 2.17.0 – Gửi dữ liệu ổn định khi mạng yếu
- **Mạng yếu không còn kẹt:** ảnh và bản vẽ được gửi tới khi xong, không bị cắt sau 2 phút rồi gửi lại từ đầu. Mạng yếu thì gửi từng ảnh, mạng tốt thì tự tăng lên 3 ảnh cùng lúc. File đã lên máy chủ thì không gửi lại.
- **Không mất ảnh, điểm chưa gửi:** khi máy chủ từ chối hoặc hết phiên đăng nhập, thay đổi vẫn nằm trên máy. Chỉ khi bạn tự bấm *Bỏ mục bị từ chối*, tự *Đăng xuất*, đổi sang tài khoản khác, hoặc bị gỡ khỏi dự án thì thay đổi chưa gửi mới bị xóa.
- **Mở lại app là gửi tiếp ngay**, không phải đợi.
- **Dòng trạng thái rõ hơn:** xanh lá = đã gửi hết; xanh dương = đang gửi (số còn lại giảm dần); cam = đang chờ hoặc mạng yếu; đỏ = cần xử lý. **Chạm vào dòng này** để xem còn bao nhiêu điểm, ảnh, bản vẽ; *Gửi ngay*; *Đăng nhập lại*.
- **Dùng được app trong lúc gửi:** sửa lỗi lớp màu xám che màn hình khi đang đồng bộ.
- **Giới hạn:** khi chuyển sang app khác hoặc tắt màn hình, điện thoại có thể tạm dừng việc gửi; mở lại app thì gửi tiếp.
- **Cập nhật khi máy còn thay đổi chưa gửi:** cứ đóng hẳn app rồi mở lại, thay đổi được giữ nguyên. **Không** đăng xuất, gỡ app hay xóa dữ liệu trình duyệt.
- Luật Firebase không đổi so với bản 2.16.0.

## Có gì mới trong bản 2.16.0 – Bảo mật và đồng bộ an toàn hơn
Bản này không thêm nút mới; chủ yếu sửa lỗi bảo mật và lỗi mất dữ liệu khi nhiều người cùng sửa.
- **Lọc dữ liệu nhận về:** dữ liệu từ máy chủ và từ file sao lưu .pmk được kiểm tra trước khi hiện (mã, loại, trạng thái, số trang, màu đội, logo…). Chặn kiểu chèn mã độc vào tên/ghi chú để chạy trên máy người khác.
- **Khóa trang chặt hơn:** trang chỉ chạy mã của chính app và Firebase/Google (CSP); trình đọc PDF tắt chế độ chạy mã nhúng trong file.
- **Không còn ghi đè cả điểm:** khi sửa, app chỉ gửi đúng ô đã đổi. Hai người sửa hai ô khác nhau của cùng một điểm thì giữ cả hai. Tick bước được gộp theo từng bước, đổi đội/nhóm không bị máy khác xóa mất.
- **Báo khi cùng sửa một ô:** nếu bạn và người khác cùng sửa đúng một ô, bản gửi sau được giữ, chuông thông báo hiện dòng cam "Bạn và người này cùng sửa điểm…" để hai bên biết mà kiểm lại.
- **Mã điểm và số báo cáo không trùng:** mã điểm (VM-01…) và số báo cáo của dự án nhóm được máy chủ cấp. Khi mất mạng, số báo cáo lấy theo máy và app nhắc có thể trùng.
- Tạo dự án nhóm mới: sau khi người quản trị dán luật Firebase mới, chỉ email có trong danh sách được phép mới tạo được (xem HUONG-DAN-LUAT-FIREBASE.md).
- Lưu ý: máy còn ở bản cũ vẫn gửi cả điểm như trước, nên cả nhóm cần cập nhật lên 2.16.0.

## Có gì mới trong bản 2.15.0 – Nhóm bản vẽ
- Màn hình dự án, cạnh chữ **Bản vẽ** có nút **Nhóm**: thêm nhóm (VD *Tầng 1*, *Block A*, *Cửa nhôm kính*), đổi tên, đổi thứ tự bằng nút ↑ ↓, xóa nhóm. Xóa nhóm **không xóa bản vẽ**: bản vẽ của nhóm đó về mục *Chưa phân nhóm*.
- Mỗi bản vẽ thuộc **một** nhóm. Danh sách bản vẽ gom theo nhóm, mỗi nhóm có dòng tiêu đề (số bản vẽ, số điểm, số điểm chưa xong); chạm tiêu đề để **thu gọn / mở** – máy nhớ nhóm nào đang thu gọn. Bản vẽ chưa có nhóm nằm ở mục *Chưa phân nhóm* cuối danh sách.
- **Thêm bản vẽ PDF** khi dự án đã có nhóm: app hỏi đưa bản vẽ vào nhóm nào (mặc định nhóm lần trước). Có thể gõ tên để **tạo nhóm mới** ngay trong hộp này.
- **Chuyển nhóm**: menu ⋮ của bản vẽ → *Chuyển vào nhóm…*, hoặc bấm **Chọn** → chọn nhiều bản vẽ (chạm vòng tròn ở tiêu đề nhóm để chọn cả nhóm) → nút **Nhóm…**.
- **Bộ lọc** của khu thống kê có thêm mục *Nhóm bản vẽ* (chọn nhiều); thống kê, danh sách, Bảng quản lý và *Lập báo cáo* đi theo bộ lọc.
- **Lập báo cáo PDF**: danh sách bản vẽ chia theo nhóm, tick ô ở tiêu đề nhóm để chọn cả nhóm.
- **Bảng quản lý**: tiêu đề mỗi bản vẽ có thẻ tên nhóm, các bản vẽ xếp theo thứ tự nhóm.
- **Excel**: thêm cột *Nhóm bản vẽ* ở sheet Danh sách và các sheet công tác thi công.
- Nhân bản bản vẽ giữ nguyên nhóm; sao chép sang dự án khác thì vào nhóm cùng tên ở dự án đích (chưa có thì tạo thêm nếu anh/chị có quyền sửa nhóm ở đó).
- **Dự án nhóm**: chỉ **Quản lý dự án** tạo, đổi tên, xóa, đổi thứ tự nhóm. Quản lý và **Biên tập** chuyển được bản vẽ giữa các nhóm đã có. Đóng góp và Chỉ xem thấy danh sách theo nhóm nhưng không sửa.
- **Lưu ý cập nhật**: mọi thành viên dự án nhóm nên mở lại app để nhận bản 2.15.0. Máy còn bản cũ sẽ thấy danh sách không chia nhóm, và nếu máy đó **đổi tên** một bản vẽ thì bản vẽ đó rơi về *Chưa phân nhóm*. Luật bảo mật Firebase (firestore.rules, storage.rules) **không đổi**.

## Có gì mới trong bản 2.14.0 – Lọc theo thời gian cập nhật
- Bộ lọc > nhóm **Thời gian** có thêm lựa chọn **Lần cập nhật gần nhất** bên cạnh **Ngày tạo** (mặc định, như trước).
- Kết hợp với Hôm nay / Hôm qua / 7 ngày qua / 30 ngày qua / Chọn ngày… để xem những điểm vừa được sửa: đổi nội dung, trạng thái, tick bước, thêm/xóa ảnh, đổi đội, xuất báo cáo, kể cả thay đổi do người khác gửi lên (dự án nhóm).
- Thanh lọc ghi rõ "cập nhật hôm nay", "cập nhật 7 ngày qua"…; áp dụng cho bản vẽ, danh sách, Bảng quản lý, màn hình dự án, xuất nhanh bản vẽ và báo cáo PDF (ô "chỉ lấy điểm theo bộ lọc"). File Excel vẫn xuất đủ mọi điểm như trước, có sẵn cột ngày sửa để lọc trong Excel. Bấm **Bỏ lọc** thì trở về *Ngày tạo*.

## Bản 2.13.1 – hàng chọn đội có thanh trượt
- Thẻ điểm Hiện trạng: khi có nhiều đội không đủ chỗ, hàng *Đội phụ trách* có nút **‹ ›** hai đầu và **thanh trượt** bên dưới (kéo, chạm rãnh, lăn chuột hoặc kéo hàng chip bằng chuột). Đội đang chọn luôn được đưa vào tầm nhìn.

## Có gì mới trong bản 2.13.0 – Đội thi công theo màu (Hiện trạng) + cỡ ký hiệu khi phóng to/thu nhỏ
- **Khai báo đội** (chỉ Quản lý dự án): menu ⋮ của bản vẽ → **Đội thi công** → *+ Thêm đội*, đặt tên, chạm chấm màu để đổi màu. Đội đã dùng thì chỉ *Ngừng dùng* (dữ liệu cũ giữ nguyên).
  Nếu đã có điểm Hiện trạng đặt tiêu đề kiểu "Đội 1", "Tổ kính", hộp này đề nghị **chuyển tiêu đề thành đội** (giao đúng đội cho các điểm đó, tiêu đề giữ nguyên; "Đội 1" không lẫn với "Đội 10").
- **Giao đội cho điểm**: trong thẻ điểm Hiện trạng chọn ở hàng *Đội phụ trách* (Quản lý, Biên tập, và Đóng góp với điểm do mình tạo). Điểm mới tự lấy đội dùng lần trước.
  Bảng quản lý: nút đội trên từng dòng + **Giao đội…** cho nhiều điểm cùng lúc.
- **Tick bước**: *Xong bước này* ghi luôn đội phụ trách. Bước do đội khác làm thì bấm **▸** cạnh nút để chọn đội (chỉ đổi cho bước đó). Quản lý/Biên tập chạm tên đội trên bước đã tick để sửa.
  Điểm có bước do đội khác làm: dòng nhắc vàng trong thẻ, bước đó tô vàng, ký hiệu có **chấm cam**. Đổi đội phụ trách thì các bước cũ vẫn tính cho đội cũ.
- **Bản vẽ**: nút **bảng màu** trên thanh trên cùng (chỉ hiện khi dự án có đội) gạt giữa *tô theo trạng thái* và *tô theo đội*. Theo đội: lõi lục giác màu đội phụ trách (chưa giao = trắng viền đứt),
  vòng ngoài chia theo bước, mỗi đoạn màu đội đã làm (xám = chưa làm). Bảng chú giải góc dưới: số điểm phụ trách / tham gia, chưa giao, có đội khác làm; chạm một dòng để làm nổi các điểm đó.
- **Bộ lọc**: đội (chọn nhiều, tính theo đội phụ trách hoặc có tham gia làm bước) và *Có bước do đội khác làm*.
- **Excel**: cột *Đội phụ trách*, *Đội khác tham gia*; sheet công tác có cột đội từng bước (ô vàng = đội khác); sheet mới **Theo đội** (đội × công tác × bước).
- **Báo cáo PDF**: tùy chọn *Tô màu Hiện trạng theo đội*; bảng tổng hợp có cột *Phụ trách / Đội*; Phụ lục 2 ghi đội ở từng bước; dải chú giải bản vẽ có màu đội.
- **Cỡ ký hiệu khi phóng to/thu nhỏ**: trước đây ký hiệu luôn giữ một cỡ trên màn hình nên khi xem toàn bản vẽ thì trông quá to, phóng to thì quá nhỏ; dấu tick lại to/nhỏ theo bản vẽ nên lệch với số của nó.
  Nay ký hiệu nhỏ lại khi thu nhỏ và lớn dần khi phóng to (có giới hạn); số trên dấu tick theo cỡ ô tick. Menu ⋮ → **Cỡ ký hiệu**: Nhỏ / Vừa / Lớn (nhớ trên máy).
- Dự án nhóm: danh sách đội đồng bộ như danh sách công tác (chỉ Quản lý sửa). **Luật Firebase (firestore.rules) không đổi.**

## Có gì mới trong bản 2.12.0 – Bảng quản lý: nhóm theo bản vẽ + bộ lọc mới
- **Nhóm theo bản vẽ** với mọi kiểu sắp xếp (sắp xếp áp dụng trong từng nhóm). Mỗi nhóm có dòng tiêu đề: tên bản vẽ · số điểm · chưa xong · quá hạn; dòng này dính trên đầu khi cuộn.
- Mở bảng: các nhóm **thu gọn** hết. Chạm tiêu đề để mở / thu gọn; nút **Mở tất cả / Thu gọn tất cả** ở bên phải dòng tổng.
  Đang tìm kiếm thì nhóm có kết quả tự mở. Bấm *Chi tiết* rồi đóng bản vẽ: bảng giữ nguyên nhóm đang mở.
- Ô chọn ở tiêu đề nhóm: chọn hết điểm của bản vẽ đó (kể cả khi đang thu gọn) để đổi trạng thái / phụ trách / hạn hàng loạt.
- Ô **Nhóm: theo bản vẽ / không nhóm** cạnh ô Sắp xếp (app nhớ lựa chọn trên máy).
- **Bộ lọc** thêm: bước trạng thái cụ thể, hạn xử lý (quá hạn / 7 ngày tới / chưa đặt hạn), phụ trách chọn nhiều + *Chưa giao phụ trách*, báo cáo, ảnh. Bộ lọc vẫn dùng chung cho màn hình dự án, bản vẽ và *Lập báo cáo theo bộ lọc*; mở lại dự án thì bộ lọc được xóa như trước.

## Có gì mới trong bản 2.11.0 – Xuất báo cáo: chuyển trạng thái + ghi số báo cáo lên điểm

- **Lập báo cáo PDF** có ô *"Sau khi xuất: chuyển trạng thái và ghi số báo cáo lên điểm"* (mặc định bật, app nhớ theo từng dự án).
  Bỏ chọn khi xuất báo cáo nội bộ.
- Khi bật, các điểm trong báo cáo **đang ở bước đầu** được chuyển: Vướng mắc → **Đã gửi**, Phát sinh → **Đã trình**,
  Thay đổi thiết kế / Lỗi / An toàn / Nghiệm thu / Ghi chú → **Đang xử lý**. **Hiện trạng không đổi** (tự tính theo công tác).
  Điểm đã ở bước sau hoặc đã xong giữ nguyên, không bị kéo lùi.
- Xuất xong có nút **Hoàn tác** (khoảng 10 giây): trả lại trạng thái, số báo cáo vẫn ghi trên điểm.
- Thẻ điểm có mục **Đã xuất trong báo cáo**: `Số 03 · 03/12/2026 · tên người xuất`. Chạm vào để chia sẻ / lưu file
  (nếu báo cáo nằm trên máy này) hoặc xem các điểm trong báo cáo. Ô nét đứt = file báo cáo nằm trên máy người xuất.
- **Xóa báo cáo** (mục *Báo cáo đã xuất*) → số báo cáo được gỡ khỏi các điểm; **trạng thái giữ nguyên**.
  Báo cáo không còn trên máy nào (xóa dữ liệu trình duyệt, khôi phục .pmk…): Quản lý / Biên tập gỡ trong thẻ điểm.
- Dự án nhóm: chỉ **Quản lý** và **Biên tập** chuyển trạng thái / ghi số báo cáo. **Đóng góp** và **Chỉ xem** xuất là báo cáo nội bộ
  (không đổi gì trên điểm). **Rules Firestore không đổi.**
- Chuông thông báo: mỗi báo cáo **gộp thành 1 dòng** ("Xuất báo cáo gồm N điểm · X điểm → Đã gửi…"); chạm để mở danh sách các điểm.
- Excel danh sách điểm có thêm cột **Báo cáo đã xuất**.
- Sao chép / nhân bản điểm sang bản vẽ, dự án khác: không mang theo số báo cáo. Báo cáo xuất trước bản 2.11 không gắn ngược được.

## Có gì mới trong bản 2.10.0 – Thông báo thay đổi (dự án nhóm)
- **Nút chuông 🔔** ở màn hình chính (thông báo của mọi dự án nhóm anh/chị tham gia) và ở màn hình dự án (chỉ dự án đó). Số đỏ = số thông báo chưa đọc.
- Báo **ngay** khi có người (kể cả chính mình) thêm điểm, đổi trạng thái, đổi phụ trách, đổi hạn, tick / bỏ tick bước thi công, thêm ảnh, sửa nội dung, xóa điểm.
  Mỗi dòng ghi: mã điểm, tiêu đề, thay đổi (VD *Trạng thái: Mới ghi nhận → Đã gửi*), người sửa, giờ.
- Chạm vào thông báo → mở bản vẽ tại điểm đó (thông báo được đánh dấu đã đọc). Menu ⋮ trong bảng thông báo: **Đánh dấu tất cả là đã đọc**, **Xuất Excel danh sách thông báo**, **Chọn dự án nhận thông báo…** (tắt theo từng dự án).
- Gộp cho gọn: cùng một người sửa cùng một điểm nhiều lần trong 15 phút (chưa đọc) → một dòng; điểm mới bị sửa ngay trước khi mình xem → vẫn chỉ là *Điểm mới*; nhận một lúc hơn 50 điểm (VD khôi phục phiên bản) → một thông báo chung.
- Lưu ý: thông báo do app trên từng máy tự tạo khi nhận dữ liệu (không cần máy chủ, **không đổi rules Firebase**). Khi đóng app, mở lại vẫn thấy thông báo, nhưng điểm bị đổi nhiều lần chỉ hiện từ lần mình xem gần nhất đến hiện tại. Đã đọc / chưa đọc tính riêng từng máy. Thông báo quá 30 ngày tự xóa. Lần đầu tải một dự án trên máy mới không tạo thông báo.
- Không có thông báo đẩy khi app đóng (chỉ hiện trên nút chuông khi mở app). Dự án cá nhân (không làm việc nhóm) không có thông báo.

## Bản 2.9.1 – Bảng quản lý
- Sửa **tiêu đề** và **ghi chú** ngay trên dòng của Bảng quản lý (bấm ra ngoài hoặc Enter ở ô tiêu đề là lưu).
- Sửa lỗi hiển thị trên laptop: ô trạng thái của điểm Hiện trạng theo công tác bị dồn chữ thành cột dọc và đè lên nút *Xong bước này*.

## Có gì mới trong bản 2.9.0
- **Bảng quản lý ghi chú** (màn hình dự án → nút **Bảng quản lý** cạnh *Bộ lọc*, hoặc menu ⋮ → *Bảng quản lý ghi chú*): mọi điểm của toàn dự án trên một bảng – điện thoại hiện dạng thẻ, laptop (màn hình rộng) hiện dạng bảng mỗi điểm một dòng.
  - Mỗi dòng có **ô vị trí** cắt từ bản vẽ quanh điểm (có ký hiệu, vùng, mũi tên), **ảnh** của điểm, tiêu đề + ghi chú, **trạng thái**, **phụ trách**, **hạn xử lý** và nút **Chi tiết**.
  - **Sửa nhanh ngay trên dòng**: chọn trạng thái, gõ phụ trách, chọn hạn (quá hạn tô đỏ); điểm Hiện trạng theo công tác có nút **Xong bước này**; nút 📷 để **chụp / chọn ảnh** thêm vào điểm; chạm ảnh để xem lớn.
  - **Chọn nhiều dòng** (ô vuông đầu dòng hoặc *Chọn tất cả*) → đổi **Trạng thái… / Phụ trách… / Hạn xử lý…** một lần. Chọn nhiều loại khác nhau thì chọn theo mức (*Bước đầu / Đang xử lý / Đã xong*), app tự đổi sang trạng thái tương ứng của từng loại. Điểm không có quyền sửa và điểm Hiện trạng theo công tác (trạng thái tự tính) được bỏ qua và báo số lượng.
  - **Tìm**, **sắp xếp**, **Bộ lọc** (dùng chung bộ lọc của màn hình dự án, có lọc theo bản vẽ).
  - **Chi tiết** (hoặc chạm ô vị trí) → mở bản vẽ, phóng tới điểm và mở thẻ chi tiết; đóng bản vẽ là **quay lại bảng** đúng chỗ đang xem.
  - Dự án nhóm: thành viên chỉ sửa được điểm mình có quyền (Đóng góp: điểm của mình); ô vị trí tự tải bản vẽ từ máy chủ nếu máy chưa có.
- **Đồng bộ nhanh hơn**: điểm gửi trước ảnh (máy khác thấy điểm mới sau ~1–2 giây), nhiều điểm gom chung một lần ghi và cấp số một lượt, 3 ảnh gửi cùng lúc; máy nhận tải ảnh nhỏ trước, rồi bản vẽ, ảnh lớn sau cùng; mở bản vẽ / xem ảnh thì việc tải nền tạm nhường mạng. Sửa 2 lỗi làm thay đổi bị "kẹt" đến lần sửa sau (thay đổi mới trong lúc đang gửi; ảnh về trong lúc đang tải dở). **Không cần dán lại rules.**

## Bản 2.8.1 – sửa lỗi
- **Xuất Excel bị hỏng** (Excel báo *We found a problem with some content…* rồi *cannot be opened or repaired*) khi dự án có điểm Hiện trạng theo công tác thi công: đã sửa. Không cần dán lại `firestore.rules`.

## Có gì mới trong bản 2.8.0 – Hạng mục thi công (loại Hiện trạng)
- **Khai báo công tác** (chỉ **Quản lý dự án**; dự án cá nhân: chủ máy): menu ⋮ của dự án → **Công tác thi công**. Mỗi công tác là một chuỗi bước làm theo thứ tự, VD *Cửa nhôm kính*: Lắp khung → Vào kính → Bơm keo → Vệ sinh & lắp phụ kiện; *Trần thạch cao*: Dựng khung → Bắn tấm → … Đổi tên, thêm, đổi thứ tự bước bất cứ lúc nào. Công tác đã có điểm dùng thì không xóa được, chỉ **Ngừng dùng** (ẩn khi ghi nhận mới, dữ liệu cũ giữ nguyên).
- **Thẻ điểm Hiện trạng**: chọn **Công tác** → danh sách bước thay chỗ 3 nút trạng thái. Bấm **Xong bước này** (ngày mặc định hôm nay, sửa được); app ghi **ngày + người tick**. Bỏ tick một bước thì các bước sau cũng bỏ. Trạng thái tự tính: chưa bước nào = *Cần xử lý*, có bước = *Đang xử lý*, đủ bước = *Đã xong*. Điểm Hiện trạng mới tự chọn lại công tác dùng lần trước; chọn *Không theo dõi hạng mục* thì dùng như cũ.
- **Người tick**: dự án nhóm lấy tên tài khoản Google; dự án cá nhân hỏi tên một lần (đổi ở menu ☰ màn hình chính → *Tên người tick*).
- **Tick nhanh**: nút ✓ ở thanh dưới bản vẽ → chọn công tác → chạm ký hiệu Hiện trạng là xong bước kế tiếp (có nút **Hoàn tác**). Điểm của công tác khác bị làm mờ.
- **Hiển thị / báo cáo**: nhãn tiến độ `2/4` cạnh ký hiệu trên bản vẽ và trong PDF xuất; báo cáo có dòng tiến độ trong bảng tổng hợp và danh sách từng bước (ngày – người) ở Phụ lục 2; Excel có thêm cột *Tiến độ thi công* và **mỗi công tác một sheet**, mỗi bước một cột.
- **Bộ lọc**: thêm *Công tác thi công* và *Chưa xong bước…* (VD: các cửa chưa bơm keo).
- Sao chép bản vẽ sang dự án khác: công tác của các điểm được chép theo (nếu anh có quyền sửa công tác ở dự án đích); chọn *Đặt lại trạng thái* thì xóa luôn các tick.
- **Dự án nhóm:** cần dán lại `firestore.rules` bản 2.8 (xem đầu file HUONG-DAN-LAM-VIEC-NHOM.md). Mọi thành viên mở lại app để nhận bản 2.8.0.
