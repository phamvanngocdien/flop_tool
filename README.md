# FLOP Agent VN (kfa-vn)

Bản **tiếng Việt** của [Kriptolia FLOP Agent](https://github.com/kriptolia/flop-agent), dành cho FLOP Testnet. Công cụ dùng chính ví của bạn để mua inference đã được xác minh từ miner của người khác, qua SDK chính thức `@flop-labs/sdk`. Người dùng cần làm gì: cài đặt một lần, rồi chạy `auto` hoặc mở giao diện `web`.

Hướng dẫn từng bước: **[HUONG-DAN.md](HUONG-DAN.md)**.

## Có gì mới so với bản gốc

| | |
|---|---|
| **Chỉ tiếng Việt** | Toàn bộ thông báo, hướng dẫn và câu hỏi inference đều bằng tiếng Việt (34 câu hỏi ngắn, không lặp trong một lượt chạy). |
| **2 ví** | `--keystore w1.json,w2.json` (hoặc `KFA_KEYSTORES` trong `.env`). Mỗi ví có sổ ghi riêng, chạy song song, ví 2 lệch giờ 45 giây, **hai ví không bao giờ dùng cùng một miner cùng lúc**. Lệnh `status`, `claim`, `spend`, `recover` cũng chạy lần lượt cho cả hai ví. |
| **`auto`: chu kỳ 24 giờ** | Thu hồi kênh treo, xin faucet khi đến lượt, chi tiêu toàn bộ số dư khả dụng, chờ rồi lặp lại. Nhớ lịch claim kể cả khi tắt máy rồi mở lại. |
| **Cải thiện inference** | Hồ sơ miner cục bộ (tỷ lệ thành công và độ trễ của chính ví bạn; hỏng 2 lần liên tiếp thì nghỉ 30 phút); phí cao thì **chờ phí hạ** thay vì bỏ cuộc; tự nâng mức thanh toán mỗi phiên để phí mở kênh chỉ ~5%; chờ miner đang bận thay vì dùng chung; câu hỏi ngắn bằng tiếng Việt để ít hết thời gian. |
| **`web`: giao diện terminal** | Chia đôi màn hình cho 2 ví, log trực tiếp, nút chạy/dừng/claim/recover, **phí mạng cập nhật 8 giây một lần** (hệ số, phí mở kênh, phí hoàn tiền, độ trễ chốt khối, biểu đồ nhỏ) và **đồng hồ đếm ngược số ngày còn lại của testnet**. |

## Cài đặt

Cần Node.js 20 trở lên.

```
npm install
```

## Dùng nhanh

```
npm start                       # mở Menu Terminal tương tác (chọn ví & chế độ bằng ↑ / ↓)
node kfa.mjs web                # mở giao diện web, in ra địa chỉ http://127.0.0.1:8787/?t=...
node kfa.mjs auto               # hoặc chạy thẳng trong terminal
node kfa.mjs miners             # xem miner (không tốn tiền, không cần ví)
node kfa.mjs status             # số dư và kênh đang chờ của cả 2 ví
```

Không dùng `.env` thì truyền thẳng: `node kfa.mjs auto --keystore wallets/w1/flop.keystore.json,wallets/w2/flop.keystore.json`.

Tệp ví cần dùng là **`flop.keystore.json`** (đã mã hóa bằng mật khẩu). Công cụ **không đọc và không cần** `agent_identity.json`, tệp đó chứa seed/mnemonic dạng chữ rõ, hãy cất kỹ và không bao giờ đưa lên mạng.

## Quy tắc chương trình (rất quan trọng)

- Chỉ khoản thanh toán **đã kết toán cho miner của người khác** được tính. Chi cho miner của chính bạn không tính; phí mạng không tính.
- Nhiều ví do cùng một người điều khiển được coi là **một người tham gia**. Chạy 2 ví **không nhân đôi voucher**, chỉ tăng chi phí phí mạng. Công cụ chạy được 2 ví vì bạn yêu cầu, nhưng không có tính năng chuyển FLOP giữa các ví hay che giấu mối liên hệ giữa chúng.
- Ngày kết thúc testnet trong bộ đếm là **dự kiến** (28/02/2027, tức 90 ngày sau 30/11/2026). Đổi bằng `--end-date YYYY-MM-DD` khi có thông báo chính thức.

## Các lệnh

Xem `node kfa.mjs --help`. Tóm tắt thêm cho bản này:

```
auto   [--cycles n] [--fee-wait phút] [--budget FLOP] [--per-session FLOP] [--max-per-session FLOP] [--sessions n] [--end-date YYYY-MM-DD]
web    [--port 8787] [--end-date YYYY-MM-DD]
```

Mặc định của `auto` và `web`: mỗi phiên tối đa 3 FLOP (miner hiện đòi 0,9–3 FLOP), tối đa 30 phiên mỗi chu kỳ, chờ phí hạ tới 120 phút, chi toàn bộ số dư trừ phần dự phòng phí.

## Bảo mật

- Giao diện web chỉ lắng nghe `127.0.0.1`; mọi yêu cầu cần token ngẫu nhiên trong địa chỉ; chặn Host/Origin lạ; CSP theo nonce; không tải gì từ bên ngoài.
- Mật khẩu ví **không bao giờ đi qua trình duyệt**: nhập ở terminal khi khởi động (hoặc đặt biến môi trường). Lưu mật khẩu trong `.env` là chữ rõ, chỉ nên dùng trên máy riêng của bạn và `.env` đã nằm trong `.gitignore`.
- Sổ ghi nằm ở `~/.kriptolia-flop-agent` (giữ nguyên vị trí của bản gốc, nên kênh đang chờ từ bản cũ vẫn được thu hồi), quyền `600`.

## Kiểm thử

```
npm test
```

Gồm các test logic gốc (giữ nguyên bảng thông báo Thổ/Anh cũ trong `test/fixtures` chỉ để kiểm tra), kiểm tra bản Việt đủ khóa/placeholder, mô phỏng 2 ví chạy song song, controller, máy chủ web và giao diện (jsdom).

## Giấy phép

MIT, theo bản gốc. Mã nguồn gốc: Kriptolia FLOP Agent.
