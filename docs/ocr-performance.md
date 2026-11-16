# Tăng tốc dò căn — 16/11/2026

## Chỗ chậm và thay đổi

- Trước đây mỗi lần dò đều mở Python, import PyTorch/EasyOCR và tạo `Reader`. Nay một tiến trình xử lý tuần tự nhiều yêu cầu, giữ cùng mô hình trong RAM. Tự đóng sau 5 phút không dùng; hủy lượt dò sẽ dừng cây tiến trình Python, lượt tiếp theo mở lại sạch. Chỉ giữ một mô hình để tránh nhiều lượt OCR tranh CPU/RAM.
- Chỉ mục theo dấu vân tay mặt bằng + phiên bản OCR + mã căn thay thế việc tìm trong toàn bộ lịch sử. Ảnh hợp lệ của phiên trước cũng dùng được. Giữ ảnh, gốc cắt, toàn bộ ứng viên và tọa độ gốc, tạo bản ghi duyệt mới cho phiên hiện tại. Không tự ghi nhớ hoặc gắn lên VHUB.
- Nếu nhiều mã trong cùng vùng đã đọc được, chỉ chạy OCR cho ảnh đầu. Trong một lượt dò nhóm, vùng có biên cắt giống hệt và đã chạy đủ các góc cũng được dùng lại khi chưa tìm thấy mã đích. Không dùng kết quả dừng sớm theo mã khác để kết luận một mã không tồn tại.
- Không dùng cache khi bấm **Quét lại**, lấy vùng đang xem, chỉ lấy ảnh, thay bán kính hoặc chỉ định mốc khác. Bản ghi sai phiên bản, sai mặt bằng, thiếu ảnh hoặc tọa độ không hợp lệ bị loại. Phiên bản nhận diện vẫn là 3 vì các bước ảnh/nhận diện không đổi.

Giữ nguyên độ phân giải, CLAHE, góc xoay, vùng chồng lấn, giới hạn tin cậy, danh mục mã và phép đổi tọa độ. Không đoán O thành 0 hoặc bỏ số 0 đầu. EasyOCR hỗ trợ gọi nhiều ảnh qua cùng đối tượng [`Reader`](https://www.jaided.ai/easyocr/documentation/).

## Đo tại máy phát triển

Ảnh mẫu lấy từ vùng Golden City đã lưu: cắt 640 × 480 pixel ở gốc `(0, 296)` của scan `07f91652-3d5a-4a68-a6d9-391e6997a50b`. Chạy đủ cấu hình Golden City mặc định, không giới hạn danh mục mã trong phép đo này.

| Lượt đọc cùng ảnh | Thời gian |
| --- | ---: |
| Python riêng, nạp mô hình mỗi lần (cách cũ) | 32,064 giây |
| Tiến trình giữ mô hình, lượt đầu | 32,966 giây |
| Tiến trình giữ mô hình, lượt kế tiếp | 25,945 giây |

Lượt đã nạp mô hình giảm khoảng **19,1% thời gian** trên mẫu này. Cả ba lượt trả về **21 ứng viên trùng hoàn toàn**, so sánh toàn bộ JSON: mã, hộp chữ, polygon, góc, tọa độ và độ tin cậy. Đây là phép đo một vùng ảnh trên một máy, không phải đánh giá độ chính xác hoặc tốc độ trên toàn bộ dự án. Vùng chưa quét vẫn cần thời gian nhận diện; lượt đầu vẫn phải nạp mô hình.

Kiểm tra thêm chỉ mục trên dữ liệu lưu: 346 mã Golden City có kết quả hợp lệ; tra 20 mã đầu có cache từ 5 ảnh mất khoảng 0,42 ms, không cần OCR thêm. Số này **chỉ là thời gian tra chỉ mục**, không bao gồm ghi bản ghi phiên mới, gửi API và tải ảnh lên giao diện; các mã mẫu không được xác nhận là vẫn chờ gắn trên VHUB.

Sau khi khởi động bản mới, kiểm tra thêm API thật với **10 căn đang chờ gắn của Hải Vân Bay đã có ảnh OCR hợp lệ**: máy chủ xử lý **15 ms**, gửi yêu cầu và đợi trạng thái hoàn tất khoảng **132 ms** (thăm dò mỗi 100 ms). Không chạy OCR thêm; so sánh lại toàn bộ ứng viên, gốc ảnh và kích thước với bản gốc đều trùng. Vị trí đã ghi nhớ và nháp giữ nguyên, không ghi lên VHUB. Phép đo không bao gồm tải ảnh và vẽ canvas, không đại diện cho vùng mới chưa OCR. Biên bản cục bộ: `.data/run/ocr-speed/live-cache.json`.

Kết quả cục bộ: `.data/run/ocr-speed/benchmark.json`, `cache.json`, `sample.json`, `sample.png` (không đóng gói nguồn). Tái đo ảnh bất kỳ:

```powershell
node scripts/benchmark-ocr.mjs IMAGE.png vinhomes-golden-city
```

## Kiểm tra hồi quy

- Node: lọc trạng thái, lấy mẫu không trùng, cách ly cache theo mặt bằng/phiên bản và yêu cầu mới, giữ ứng viên nhiều vị trí; tiến trình OCR dùng lại, xử lý hàng đợi, hủy và phục hồi sau lỗi.
- Python: mô hình dùng lại, thread pool chỉ khởi tạo một lần; giữ các kiểm tra mã/tiền xử lý/tọa độ trước đó.
- Edge mô phỏng: lọc cả ba trạng thái, chọn 10/20, gửi đúng mã trong bộ lọc, mở ảnh kết quả nhóm, Quét lại bỏ cache; không tự ghi nhớ/gắn.
- Các kiểm thử gắn/lưu VHUB và mapping 2D → 360 vẫn chạy trên dữ liệu mô phỏng, chặn mạng.
