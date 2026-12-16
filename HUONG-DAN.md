# Hướng dẫn: chạy 2 ví và giao diện web

Hướng dẫn này theo đúng cấu trúc thư mục của bạn:

```
flop-agent-vn/
├── .env                          (bạn tạo, xem bước 2)
├── kfa.mjs  web/  ...
└── wallets/
    ├── w1/
    │   ├── flop.keystore.json    <- công cụ dùng tệp này
    │   └── agent_identity.json   <- KHÔNG dùng, chứa seed chữ rõ, cất kỹ
    └── w2/
        ├── flop.keystore.json
        └── agent_identity.json
```

> **An toàn:** `agent_identity.json` có `seedHex` (và `mnemonic`). Ai có chúng là lấy được ví. Không dán vào chat, không gửi qua mạng, không đưa lên GitHub. Nếu từng làm vậy, hãy tạo ví mới và chuyển tài sản đi.

## 1. Cài đặt

Cần Node.js 20 trở lên (`node --version`). Trong thư mục dự án:

```
npm install
```

## 2. Khai báo hai ví

```
cp .env.example .env
```

Nội dung `.env` (Windows: tạo tệp `.env` bằng Notepad, lưu dạng "All files"):

```
KFA_KEYSTORES=wallets/w1/flop.keystore.json,wallets/w2/flop.keystore.json
```

Mật khẩu: **nên để công cụ tự hỏi** khi khởi động (gõ không hiện chữ), nên không cần ghi vào tệp nào. Nếu muốn chạy không cần ngồi canh, thêm `FLOP_KEY_PASSWORD_1=...` và `FLOP_KEY_PASSWORD_2=...` vào `.env`, hiểu rằng mật khẩu khi đó nằm dạng chữ rõ trong tệp.

## 3. Kiểm tra ví

```
node kfa.mjs status
```

Bạn sẽ thấy `[ví 1]` và `[ví 2]` với địa chỉ, số dư và số ngày còn lại của testnet. Địa chỉ phải khớp với `ss58Address` trong tệp `agent_identity.json` của từng ví (`5GhFUS…` cho w1 và `5GwQv7…` cho w2). Sai mật khẩu thì báo "Không mở được ví".

## 4. Chạy

### Cách A: giao diện web (khuyên dùng)

```
node kfa.mjs web
```

Nhập mật khẩu hai ví ở terminal, rồi mở địa chỉ in ra (dạng `http://127.0.0.1:8787/?t=...`) trong trình duyệt. Đừng chia sẻ địa chỉ này: phần `?t=` là khóa truy cập.

- **Thanh trên cùng:** hệ số phí mạng hiện tại, mức (thấp / trung bình / cao), phí mở kênh và phí hoàn tiền, độ trễ chốt khối và biểu đồ nhỏ, cập nhật 8 giây một lần; bên phải là **đếm ngược** đến ngày kết thúc testnet.
- **Hai khung:** mỗi khung là một ví, có log trực tiếp, số dư, số phiên xong/lỗi, nút **chạy tự động**, **dừng**, **claim** (xin faucet một lần), **recover** (thu hồi kênh treo) và các ô cài đặt (mỗi phiên, trần mỗi phiên, max-tokens, ngân sách).
- Nhấn **dừng** sẽ dừng sau khi phiên đang chạy xong (không bỏ dở giữa chừng để khỏi kẹt tiền).
- Đổi cổng: `--port 9000`. Tắt: Ctrl+C trong terminal.

### Cách B: chỉ terminal

```
node kfa.mjs auto
```

Dừng bằng Ctrl+C (một lần = dừng nhẹ nhàng, hai lần = thoát ngay). Chạy tối đa 1 chu kỳ để thử: `node kfa.mjs auto --cycles 1`.

## 5. `auto` làm gì mỗi chu kỳ

1. **Thu hồi** kênh đang treo (nếu có) và đối chiếu thanh toán chưa rõ.
2. **Claim faucet** khi đến lượt (lần đầu 1 FLOP; sau đó gấp 2 lần số bạn đã trả kể từ lần cấp trước, tối thiểu 10 FLOP, cần có ít nhất một phiên đã kết toán ở giữa). Bị từ chối vì giới hạn 24 giờ thì công cụ hẹn đúng giờ faucet cho phép; từ chối vì chưa có phiên đã kết toán thì thử lại ngay sau khi chi tiêu.
3. **Chi tiêu** toàn bộ số dư khả dụng (trừ phần dự phòng phí) cho các miner tốt nhất:
   - xếp hạng bằng dữ liệu FLOPScan **nhân với hồ sơ cục bộ** của ví bạn (miner từng hoàn tiền cho bạn bị trừ điểm, miner nhanh được cộng điểm);
   - miner hỏng 2 lần liên tiếp nghỉ 30 phút;
   - ví kia đang dùng miner nào thì bỏ qua miner đó (chờ tối đa ~10 phút nếu đó là miner phù hợp duy nhất);
   - **phí cao thì chờ** (tối đa `--fee-wait`, mặc định 120 phút) thay vì bỏ lượt;
   - mức thanh toán mỗi phiên được nâng lên ít nhất 20 lần phí mở kênh (phí ≈ 5%).
4. **Chờ** đến lượt claim kế tiếp (~24 giờ 5 phút), kiểm tra lại mỗi 30 phút nếu chưa chi được.

## 6. Chỉnh cài đặt

| Muốn | Dùng |
|---|---|
| Giới hạn tổng chi mỗi chu kỳ | `--budget 8` (mặc định: toàn bộ số dư khả dụng) |
| Mức thanh toán mỗi phiên tối thiểu | `--per-session 0.05` |
| Miner đòi cao hơn thì bỏ qua | `--max-per-session 3` |
| Số phiên mỗi chu kỳ | `--sessions 30` |
| Độ dài câu trả lời | `--max-tokens 128` (từ 1024 trở xuống an toàn) |
| Chỉ một model | `--model qwen/qwen3-8b` |
| Chờ phí hạ lâu hơn/ngắn hơn | `--fee-wait 240` (phút) |
| Chỉ chạy 1 ví | `--keystore wallets/w1/flop.keystore.json` |
| Ngày kết thúc testnet khi có thông báo chính thức | `--end-date 2027-03-15` |

## 7. Lưu ý về 2 ví và voucher

- Theo quy định chương trình, **các ví của cùng một người là một người tham gia**. Ví thứ hai **không** tăng voucher; nó chỉ nhân đôi phí mạng. Nếu mục tiêu chỉ là voucher, 1 ví là đủ.
- Chỉ thanh toán **đã kết toán cho miner của người khác** được tính. Đừng chi cho miner của chính bạn.
- Phí mạng không tính. Vì vậy công cụ ưu tiên ít phiên hỏng (mỗi phiên hỏng tốn phí hoàn tiền mà không được tính) và chờ lúc phí thấp.
- Câu hỏi tiếng Việt chỉ để dùng tiện; nội dung câu hỏi không ảnh hưởng điểm. Điều quyết định là phiên có kết toán thành công hay không.

## 8. Xử lý sự cố

| Thông báo | Cách xử lý |
|---|---|
| `Không mở được ví: sai mật khẩu` | Gõ lại; kiểm tra đang dùng đúng `flop.keystore.json`. |
| `Tệp này không phải tệp ví FLOP` | Bạn đưa nhầm `agent_identity.json`; dùng `flop.keystore.json`. |
| `Hai tệp ví trùng một địa chỉ` | `KFA_KEYSTORES` đang trỏ hai lần vào cùng một ví. |
| `Faucet không cấp: ... chưa thấy thanh toán đã chốt` | Cần ít nhất một phiên đã kết toán; `auto` tự thử lại sau khi chi tiêu. |
| `Hệ số phí mạng hiện là ...x` | Phí cao; `auto` tự chờ. Chạy tay thì chờ hoặc thêm `--ignore-fees` (không khuyên). |
| `Chưa có miner phù hợp` | Miner đang đòi cao hơn `--max-per-session` hoặc đang bận; tăng trần hoặc chờ. |
| Web báo "mất kết nối, đang thử lại" | Trình duyệt tự nối lại; nếu terminal đã tắt thì mở lại `node kfa.mjs web`. |
| Có kênh treo sau khi tắt đột ngột | `node kfa.mjs recover --wait` (chạy cho cả hai ví). |
| Có `Connection refused` ở cổng | Cổng bận; thêm `--port 8788`. |

Sổ ghi (journal, hồ sơ miner) ở `~/.kriptolia-flop-agent`; đặt `KFA_HOME` để đổi vị trí.
