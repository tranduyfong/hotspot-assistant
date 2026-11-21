# Lấy cụm tag đã gắn trên 2D và đặt lên 360

Mở http://127.0.0.1:4318/mapping và kết nối dự án. Các tag đã gắn trên bản đồ 2D hiện ngay trên ảnh nguồn.

Hỗ trợ các dự án có mặt bằng 2D trong danh mục của tool; danh mục được dùng chung với màn hình gắn căn. Mỗi dự án/cảnh dùng profile riêng. Với bản đồ Hải Vân Bay có kích thước lớn, dùng **Toàn bản đồ** để chọn khu vực rồi **Tải nét vùng đang xem** khi cần chấm mốc chính xác.

Tag được hiển thị bằng chấm nhỏ trên 2D và lớp xem trước 360. Rê chuột lên chấm để xem mã căn.

Khung trái luôn có nền **toàn bộ bản đồ**, cùng lớp ảnh nét ở vùng đã tải. Bấm **Toàn bản đồ** để thu vừa toàn cảnh; **Phóng rộng** để mở lớn khung 2D (Esc để thu gọn). Zoom hoặc di chuyển tới vùng cần đọc rồi bấm **Tải nét vùng đang xem**. Có thể khoanh tag và chấm mốc trên toàn bản đồ, kể cả ngoài vùng ảnh chi tiết.

**Tải nét vùng đang xem** giữ nguyên vị trí và mức zoom, tải đúng phần bản đồ đang hiển thị (kể cả vùng nhìn rộng trên Hải Vân Bay). Công cụ chọn cấp ảnh phù hợp để giới hạn dung lượng; muốn đọc chữ nhỏ hơn, zoom vào đúng chỗ rồi tải nét lại. Khung nhìn 2D cũng được lưu cùng profile.

1. Chọn **Khoanh cụm tag**, bấm các đỉnh quanh những tag muốn lấy, rồi **Khép vùng chọn**.
2. Bấm **Lấy cụm tag**. Chỉ các tag đã có vị trí trên VHUB 2D nằm trong vùng khoanh được lấy. Có thể bỏ chọn từng tag trong danh sách.
3. Chọn **Chấm mốc**: bấm một điểm trên **2D**, rồi cùng vị trí trên **360** để ghép thành một cặp. Hai khung đánh cùng số mốc. Sau ít nhất **4 cặp mốc không thẳng hàng**, công cụ tự khớp cả cụm tag. Nên chấm mốc trải đều quanh cụm; có thể sửa vị trí hoặc ghép lại trong bảng mốc.
4. Chỉnh **Dịch X/Y**, **Xoay 2D**, **Tỷ lệ** hoặc yaw/pitch/roll để căn cả cụm. Khi bật **Cập nhật khi căn chỉnh**, chấm di chuyển realtime ngay trên ảnh 360 tại ứng dụng local. Bước này không gửi yêu cầu chụp ảnh hay chuyển sang tab VHUB. Ảnh nền giữ yên để dễ so sánh.
5. **Lưu profile trên máy** để giữ cụm và vị trí đặt; **Đồng bộ nhóm căn lên VHUB** để lưu vị trí các tag sản phẩm.

Để xem tag giá trong trình xem VHUB thật, bấm **Demo trực tiếp trên VHUB**. Tag nhỏ, bo tròn, có mũi nhọn và nhấp nhô nhẹ; chỉ hiện giá (ví dụ **7,7 tỷ**). Hover làm tag sáng/phóng nhẹ và hiện mã căn, đồng thời tạm dừng nhấp nhô để dễ đọc. Giá lấy từ dữ liệu sản phẩm VHUB đã đồng bộ; căn thiếu giá hiện **—**. Nút này tạo lớp runtime tạm và mở tab VHUB đang kết nối; chưa ghi dữ liệu lên máy chủ. **Ẩn lớp xem trước** xóa lớp tạm. Khi quay lại local, các thanh chỉnh vẫn cập nhật realtime tại khung local; bấm demo lần nữa nếu muốn cập nhật lớp trên VHUB.

**Chỉnh riêng từng căn bằng kéo thả:**

1. Bấm **Demo trực tiếp trên VHUB**. Thanh công cụ “Kéo từng tag” xuất hiện trên bản demo 360. Kéo tag giá tới vị trí mong muốn; chỉ căn đó di chuyển. Trong lúc kéo, camera tạm dừng điều khiển để không quay theo chuột.
2. Thả chuột để tự lưu vị trí chỉnh tay vào profile trên máy. Có **Hoàn tác kéo / Làm lại** ngay trên VHUB. Esc, thả ra ngoài trình xem hoặc đổi cảnh khi đang kéo sẽ hủy thao tác. Tag gốc của VHUB không bị di chuyển trong bước demo.
3. Quay lại local, vị trí vừa kéo được lấy về tự động; chấm chỉnh tay có màu xanh dương. Cũng có thể bật **Kéo từng căn trên ảnh 360** để kéo chấm tại local. Bấm **Về nhóm** cạnh mã căn để trả riêng căn đó về phép chuyển chung; **Bỏ chỉnh tay** trả toàn bộ về nhóm.
4. Bấm **Đồng bộ nhóm căn lên VHUB** khi đã đối chiếu xong. Tool lấy tọa độ chỉnh tay để lưu, chặn yêu cầu dùng bản profile cũ chưa nhận thay đổi từ VHUB. Kéo thả chỉ tự lưu profile cục bộ, không tự gọi API ghi hotspot lên VHUB.

Vị trí chỉnh tay được lưu riêng trong `units[].manual360` dưới dạng `ath/atv`. Tọa độ 2D `x/y` giữ nguyên. Các căn đã chỉnh tay giữ nguyên vị trí cầu khi dịch/xoay nhóm, cho tới khi bấm **Về nhóm**. Nếu đổi căn chỉnh hoặc sửa nhóm ở local, lớp kéo trên VHUB tạm khóa; bấm **Demo trực tiếp trên VHUB** lần nữa để xem và kéo đúng bản mới. Vị trí chỉnh tay được giữ khi lưu và mở lại profile.

Kéo trên VHUB dùng phép đổi tọa độ màn hình/cầu của [krpano](https://krpano.com/docu/js/#screentosphere), có tính đến kích thước stage và vị trí cầm tag; không cộng thẳng độ ngang/dọc vào góc cầu.

Nếu muốn đặt cụm bằng tay, chọn **Khoanh cụm tag** rồi bấm một vị trí trên 360. Khi chuyển sang chấm mốc thật, các điểm đặt tự sinh của cách thủ công được loại bỏ. Luồng này chỉ lấy các tag đã có trên 2D.

Sai số mốc tính được hiển thị trong bảng. Muốn kiểm chứng độc lập, chọn **Mốc mới → Kiểm tra** và chấm các vị trí khác mốc tính; những mốc này không tham gia khớp mô hình. Với luồng cụm tag, có thể đồng bộ khi đã chọn tag và xem trước vị trí hiện tại; mốc kiểm tra là tùy chọn. Tag ngoài vùng mốc vẫn được tô màu để bạn đối chiếu trên Demo, không tự khóa nút đồng bộ. Lý do khóa nút (chưa có tag, chưa xem trước bản hiện tại, nguồn mâu thuẫn hoặc thao tác đang chạy) xuất hiện ngay cạnh nút.

Khi đồng bộ, tool đọc đối chiếu từng vị trí đã tạo. Các tag đã có vị trí khác trên 360 được báo trong danh sách bỏ qua; phiên bản này chưa ghi đè vị trí có sẵn. Cần đăng nhập VHUB bằng tài khoản có quyền ghi để đồng bộ thật.

Lăn chuột để zoom ảnh 2D, Alt + kéo để di chuyển. Các nút mũi tên và phóng to/thu nhỏ điều khiển góc nhìn 360. Sau khi xoay trực tiếp trong tab VHUB, bấm **Lấy ảnh mới** trước khi đặt cụm.

Profile lưu trong `.data/mapping/profiles/`; mỗi profile thuộc một dự án, bản đồ và cảnh 360 cụ thể. Tối đa 1.000 tag mỗi nhóm. Profile hiệu chuẩn và polygon từ phiên bản cũ vẫn đọc được riêng; chúng không phải luồng đặt cụm tag bằng tay.

Kiểm tra: `npm.cmd run check` và `npm.cmd run test:e2e`.
