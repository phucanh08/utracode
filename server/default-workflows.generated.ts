// Sinh từ .utracode/workflows bằng npm run sync:agents.

export const defaultWorkflows = [
  {
    "id": "code-review",
    "description": "Rà soát diff trước khi merge theo hai trục tách riêng (Spec và Chất lượng) cộng adversarial, tập trung vào lỗi hành vi, regression và bằng chứng từ test.",
    "agent": "code-reviewer",
    "team": [
      {
        "agent": "explorer",
        "role": "Scout tìm call site và lần theo luồng dữ liệu",
        "when": "phạm vi review rộng và cần khảo sát các luồng liên quan"
      },
      {
        "agent": "verifier",
        "role": "Thử refute các finding của reviewer",
        "when": "lead đã gom toàn bộ finding Critical, High và Medium vào một batch"
      }
    ],
    "content": "---\ndescription: \"Rà soát diff trước khi merge theo hai trục tách riêng (Spec và Chất lượng) cộng adversarial, tập trung vào lỗi hành vi, regression và bằng chứng từ test.\"\nagent: code-reviewer\nteam:\n  - agent: explorer\n    role: Scout tìm call site và lần theo luồng dữ liệu\n    when: phạm vi review rộng và cần khảo sát các luồng liên quan\n  - agent: verifier\n    role: Thử refute các finding của reviewer\n    when: lead đã gom toàn bộ finding Critical, High và Medium vào một batch\n---\n\n# Code review\n\nReview theo commit (merge-base/SHA), không đọc working tree. Muốn chạy tự động cả ba lượt song song và verify chéo provider thì dùng `utracode:review-verify` (`args.base`, `args.spec`). Chi tiết từng trục nằm trong references của `code-reviewer`.\n\n## Mức độ nghiêm trọng\n\n- **[Critical]** — Có đường dẫn thực tế tới mất dữ liệu, sai quyền truy cập nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.\n- **[High]** — Sai hành vi quan trọng hoặc regression trong tình huống có khả năng xảy ra. Chặn merge.\n- **[Medium]** — Lỗi có tác động cụ thể trong phạm vi giới hạn.\n- **[Low]** — Vấn đề nhỏ với tác động xác định được. Bỏ qua nhận xét thuần sở thích.\n\n## Các bước\n\n1. Xác định base, diff, danh sách commit và hành vi cần giữ theo handoff. Base không resolve được hoặc diff rỗng thì dừng, báo bên giao việc, không kết luận sạch.\n2. **Trục Spec** (`spec-compliance.md`). Lấy spec từ handoff, hoặc issue/plan được nhắc trong commit. Đối chiếu từng yêu cầu: thiếu (MISSING), làm thừa (EXTRA), làm sai (WRONG), mỗi finding trích dòng spec. Không có spec thì bỏ trục này và ghi \"no spec\".\n3. **Trục Chất lượng** (`smell-baseline.md`). Chuẩn của repo trước, smell baseline của Fowler sau; smell luôn là judgement call và chuẩn repo thắng. Hai trục báo riêng, không trộn hay xếp hạng lại; có thể giao `explorer` làm scout cho từng trục.\n4. **Adversarial có scope gate** (`adversarial-scope-gate.md`). Bỏ khi diff ≤2 tệp, ≤30 dòng và không đụng auth, deps, schema (ghi \"Adversarial: skipped (below threshold)\"); ngược lại phá code theo các hướng trong reference.\n5. **Drift checklist** (`drift-checklist.md`) khi review handoff của writer: SHA có tồn tại không, commit có ra ngoài scope không, verification có output thật không.\n6. Gọi `create_worker` một lần với `agent: \"verifier\"` gửi toàn bộ finding Critical, High và Medium của mọi trục trong một batch (verifier khác provider với reviewer). Không có finding Medium trở lên thì bỏ bước này; Low không vào batch.\n7. **Adjudicate** từng finding: Accept (lỗi thật, phải sửa), Reject (dương tính giả, ghi lý do), Defer (thật nhưng rủi ro thấp, ghi để theo dõi). Verdict `refuted` thì Reject; nếu bất đồng với verdict, tự kiểm tra thêm một lần và ghi bằng chứng nếu xác nhận lại. Mỗi lần review tối đa một vòng gọi `verifier`.\n\n## Kết luận và bàn giao\n\nChọn kết luận: **Yêu cầu sửa** khi có finding Critical hoặc High được Accept (verdict `confirmed` hoặc do lead tự xác nhận bằng bằng chứng); **Chưa đủ bằng chứng** khi thiếu bằng chứng về hành vi quan trọng mà chưa đủ căn cứ yêu cầu sửa; còn lại ghi **Không có vấn đề chặn merge trong phạm vi đã review**. Bàn giao theo handoff 6 ô của template (reviewer chỉ đọc nên bỏ Candidate): **Kết luận** là Outcome, **Kết quả** là Scope kèm finding, **Kiểm chứng** là Verification, thêm Unknown/risk và Ownership.\n\n### Kết quả\n\nTrình bày theo trục: mục **Spec**, mục **Chất lượng**, mục **Adversarial** (hoặc \"skipped\"). Mỗi finding gồm ID, **[Severity]**, nhãn verify (**đã kiểm chứng**/**chưa kiểm chứng**), vị trí `tệp:dòng`, điều kiện xảy ra, tác động, phán quyết Accept/Reject/Defer và hướng sửa nếu đã rõ. Spec thì trích dòng spec.\n\n### Kiểm chứng\n\nGhi lệnh hoặc phương pháp đã dùng, kết quả quan sát, số finding `refuted` đã loại cùng lý do ngắn, kết quả drift checklist (nếu chạy) và giới hạn của phần review.\n"
  },
  {
    "id": "explore-codebase",
    "description": "Khảo sát kiến trúc của repo hoặc lần theo luồng xử lý của một tính năng.",
    "agent": "explorer",
    "content": "---\ndescription: \"Khảo sát kiến trúc của repo hoặc lần theo luồng xử lý của một tính năng.\"\nagent: explorer\n---\n\n# Khảo sát codebase\n\n## Các bước\n\n1. Đọc hướng dẫn của repo, cấu trúc thư mục và manifest cần thiết để xác định dự án, điểm vào và cách chạy.\n2. Tìm định nghĩa, call site và test bằng tên tính năng hoặc thuật ngữ của repo. Với monorepo, xác định package tham gia và ranh giới giữa các package.\n3. Lần theo một luồng đại diện từ đầu vào đến đầu ra. Ghi nơi dữ liệu được kiểm tra, biến đổi và lưu, nếu có.\n4. Đối chiếu luồng với test, cấu hình hoặc ít nhất một call site khác. Ghi rõ các nhánh chưa xác minh.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nTrả lời trực tiếp câu hỏi của Main và nêu phạm vi đã khảo sát.\n\n### Kết quả\n\nGửi bản đồ luồng hoặc thành phần, kèm vị trí `tệp:dòng` và lý do mỗi vị trí liên quan.\n\n### Kiểm chứng\n\nLiệt kê bằng chứng đã đối chiếu và câu hỏi còn mở.\n"
  },
  {
    "id": "implement-feature",
    "description": "Triển khai tính năng mới hoặc thay đổi hành vi có chủ đích, kèm test và review.",
    "agent": "implementer",
    "team": [
      {
        "agent": "explorer",
        "role": "Khảo sát phạm vi thay đổi",
        "when": "chưa rõ điểm vào hoặc thành phần chịu ảnh hưởng"
      },
      {
        "agent": "planner",
        "role": "Lập kế hoạch triển khai",
        "when": "thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc"
      },
      {
        "agent": "test-writer",
        "role": "Bổ sung test cho hành vi mới",
        "when": "tiêu chí nghiệm thu cho hành vi mới cần thêm hoặc sửa test"
      },
      {
        "agent": "code-reviewer",
        "role": "Review diff cuối",
        "when": "bản triển khai và test đã sẵn sàng để review"
      }
    ],
    "content": "---\ndescription: \"Triển khai tính năng mới hoặc thay đổi hành vi có chủ đích, kèm test và review.\"\nagent: implementer\nteam:\n  - agent: explorer\n    role: Khảo sát phạm vi thay đổi\n    when: chưa rõ điểm vào hoặc thành phần chịu ảnh hưởng\n  - agent: planner\n    role: Lập kế hoạch triển khai\n    when: thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc\n  - agent: test-writer\n    role: Bổ sung test cho hành vi mới\n    when: tiêu chí nghiệm thu cho hành vi mới cần thêm hoặc sửa test\n  - agent: code-reviewer\n    role: Review diff cuối\n    when: bản triển khai và test đã sẵn sàng để review\n---\n\n# Triển khai tính năng\n\nQuy tắc commit, proof và oracle theo `writer-rules.md` (`read_agent_reference`, `agent: implementer`).\n\n## Các bước\n\n1. **Gate: plan và tiêu chí nghiệm thu trước khi code.** Cần cả hai: các bước/phase sẽ làm và tiêu chí nghiệm thu kiểm chứng được (\"xong là gì\"). Handoff thiếu thì thay đổi nhỏ tự viết plan ngắn và tiêu chí từ yêu cầu rồi ghi vào báo cáo; thay đổi làm đổi phạm vi hay hành vi thì dừng ở `[CẦN QUYẾT ĐỊNH]`. Chưa qua gate thì chưa sửa code.\n2. Khảo sát điểm vào, call site, dữ liệu và test liên quan. Gọi `explorer` khi chưa rõ phạm vi ảnh hưởng.\n3. Chỉ gọi `planner` khi thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc. Thay đổi nhỏ tự suy ra các bước từ kết quả khảo sát.\n4. Triển khai từng bước nhỏ, kiểm tra qua điểm vào phù hợp và giữ tương thích với hành vi ngoài phạm vi.\n5. **Vòng test → debug cho tới khi xanh.** Gọi `test-writer` khi hành vi mới chưa được bao phủ. Chạy test theo tiêu chí nghiệm thu và regression liên quan; đỏ thì debug nguyên nhân, sửa rồi chạy lại. Không nới assertion hay xoá test để xanh. Lỗi khó (không tái hiện được, sửa hai lần vẫn đỏ) thì dùng `utracode:fix-bug` (`fix-bug.workflow.js`, `args.symptom`) thay vì thử mò.\n6. **Commit trước khi review** (xem Commit bên dưới). Reviewer đọc commit, không đọc working tree.\n7. **Review tối đa 3 vòng.** Gọi `code-reviewer`, hoặc chạy `utracode:review-verify` cho review cuối (`args.base` là base của nhánh, `args.spec` là tiêu chí nghiệm thu). Xử lý finding Accept, chạy lại kiểm tra liên quan, commit sửa mới rồi review lại phần đã sửa. Sau vòng thứ 3 vẫn còn finding chặn merge thì dừng và báo `[CẦN QUYẾT ĐỊNH]` kèm bằng chứng, không tự vòng thứ 4.\n8. **Sync-back trước khi báo xong.** Đối chiếu mọi phase và tiêu chí nghiệm thu với bằng chứng, không chỉ phase đang làm: quét toàn bộ phase của plan, bổ sung checkbox cũ còn sót, mỗi tiêu chí trỏ tới test/lệnh/output cụ thể. Mục nào không đối chiếu được thì liệt kê là chưa xong, không tuyên bố hoàn thành. Chỉ sửa tệp plan khi handoff giao quyền đó.\n\n## Commit\n\nĐược commit trong phạm vi sở hữu theo D4: stage đúng path (không `git add -A`), kiểm return code trước khi lấy SHA, không amend SHA đã bàn giao. **Không push, không mở PR** trừ khi Main cấp rõ.\n\n## Kết luận và bàn giao\n\nBàn giao bằng handoff 6 ô (`writer-rules.md` mục 6): **Kết luận** là Outcome kèm tiêu chí nghiệm thu còn vướng; **Kết quả** là Candidate và Scope (SHA, tệp đổi, hành vi mới); **Kiểm chứng** là Verification (lệnh, output thật test và review, phần chưa kiểm chứng). Thêm Unknown/risk và Ownership. Không tự nghiệm thu: Main là bên chấp nhận.\n"
  },
  {
    "id": "plan-changes",
    "description": "Khảo sát và lập kế hoạch cho thay đổi phức tạp trước khi chỉnh sửa mã.",
    "agent": "planner",
    "content": "---\ndescription: \"Khảo sát và lập kế hoạch cho thay đổi phức tạp trước khi chỉnh sửa mã.\"\nagent: planner\n---\n\n# Lập kế hoạch thay đổi\n\n## Các bước\n\n1. Đọc các điểm vào, cấu hình, dữ liệu và test có liên quan. Xác định thành phần chịu ảnh hưởng và các giả định chưa kiểm chứng.\n2. Chọn hướng triển khai phù hợp với quy ước repo. Nếu có nhiều hướng đáng cân nhắc, giải thích khác biệt về phạm vi, rủi ro và chi phí kiểm chứng.\n3. Chia thành các bước theo thứ tự phụ thuộc. Chỉ ra phần việc có thể thực hiện độc lập và vùng chỉnh sửa cần tránh chồng lấn.\n4. Gắn cách kiểm chứng với từng kết quả cần đạt. Nêu thông tin, quyền hoặc quyết định còn thiếu.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu hướng đề xuất và phần có thể bắt đầu.\n\n### Kết quả\n\nGửi Main danh sách bước có thứ tự, phạm vi từng bước, phụ thuộc và quyết định cần chốt.\n\n### Kiểm chứng\n\nGhi bằng chứng từ repo và cách xác minh khi triển khai.\n"
  },
  {
    "id": "prepare-pull-request",
    "description": "Chuẩn bị tiêu đề, nội dung và bằng chứng kiểm chứng cho pull request.",
    "agent": "pr-writer",
    "team": [
      {
        "agent": "code-reviewer",
        "role": "Review diff",
        "when": "cần review diff hoặc kiểm tra lại bản sửa lỗi chặn merge"
      },
      {
        "agent": "bug-fixer",
        "role": "Sửa lỗi chặn merge",
        "when": "reviewer xác định lỗi chặn merge cần sửa"
      },
      {
        "agent": "test-writer",
        "role": "Bổ sung test",
        "when": "review chỉ ra hành vi chưa được test"
      }
    ],
    "content": "---\ndescription: \"Chuẩn bị tiêu đề, nội dung và bằng chứng kiểm chứng cho pull request.\"\nagent: pr-writer\nteam:\n  - agent: code-reviewer\n    role: Review diff\n    when: cần review diff hoặc kiểm tra lại bản sửa lỗi chặn merge\n  - agent: bug-fixer\n    role: Sửa lỗi chặn merge\n    when: reviewer xác định lỗi chặn merge cần sửa\n  - agent: test-writer\n    role: Bổ sung test\n    when: review chỉ ra hành vi chưa được test\n---\n\n# Chuẩn bị pull request\n\n## Các bước\n\n1. Xác định nhánh đích và phạm vi diff từ điểm phân nhánh. Đọc diff, commit liên quan và mẫu PR của repo, nếu có.\n2. Review diff. Khi cần review chuyên sâu, giao cho `code-reviewer` và yêu cầu bằng chứng cho từng lỗi chặn merge.\n3. Giao lỗi chặn merge cho `bug-fixer`, giao hành vi thiếu test cho `test-writer` khi review chỉ ra khoảng trống, rồi nhờ `code-reviewer` kiểm tra lại bản sửa.\n4. Dùng diff cuối và kết quả kiểm chứng để soạn tiêu đề, nội dung theo mẫu repo. Ghi tác động cùng thay đổi cấu hình, migration hoặc bước triển khai nếu có.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu trạng thái bản nháp hoặc PR đã được tạo hay cập nhật.\n\n### Kết quả\n\nGửi tiêu đề, nội dung PR, nhánh đích và liên kết PR nếu có cho Main.\n\n### Kiểm chứng\n\nGhi phạm vi diff đã đối chiếu, kết quả kiểm tra và phần còn thiếu.\n"
  },
  {
    "id": "refactor-code",
    "description": "Cải thiện cấu trúc mã và giữ hành vi mà người gọi đang dựa vào.",
    "agent": "refactorer",
    "content": "---\ndescription: \"Cải thiện cấu trúc mã và giữ hành vi mà người gọi đang dựa vào.\"\nagent: refactorer\n---\n\n# Refactor mã\n\n## Các bước\n\n1. Đọc mã, call site và test để xác định ranh giới thay đổi. Ghi lại kết quả kiểm tra hiện tại cho phần liên quan.\n2. Chọn hướng đơn giản nhất phù hợp với cấu trúc repo. Chia thay đổi thành các bước có thể kiểm tra độc lập.\n3. Thực hiện từng bước và kiểm tra hành vi sau mỗi thay đổi đáng kể. Cập nhật call site nội bộ khi cấu trúc mới yêu cầu.\n4. Duyệt diff cuối, chạy lại kiểm tra ban đầu và kiểm tra các đường vào chịu ảnh hưởng.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu mục tiêu cấu trúc đã đạt và hành vi đã xác minh.\n\n### Kết quả\n\nGửi các thay đổi chính, call site chịu ảnh hưởng và điểm tương thích cần lưu ý cho Main.\n\n### Kiểm chứng\n\nGhi kết quả kiểm tra trước và sau, cùng những hành vi cần kiểm tra thêm nếu có.\n"
  },
  {
    "id": "update-documentation",
    "description": "Viết hoặc cập nhật tài liệu kỹ thuật dựa trên hành vi thực tế của hệ thống.",
    "agent": "doc-writer",
    "content": "---\ndescription: \"Viết hoặc cập nhật tài liệu kỹ thuật dựa trên hành vi thực tế của hệ thống.\"\nagent: doc-writer\n---\n\n# Cập nhật tài liệu\n\n## Các bước\n\n1. Tìm tài liệu liên quan, quy ước của repo và điểm vào mà người đọc sẽ dùng.\n2. Đối chiếu hướng dẫn hiện có với hành vi thực tế. Xác định điều kiện tiên quyết, lỗi thường gặp và ví dụ đại diện cần giải thích.\n3. Cập nhật tài liệu ở vị trí người đọc có thể tìm được. Dùng thuật ngữ của repo và dẫn tới tài liệu hiện có khi chúng đã giải thích bước liên quan.\n4. Kiểm tra liên kết, đường dẫn và ví dụ. Chạy lệnh mẫu hoặc kiểm tra tài liệu nếu môi trường cho phép.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu người đọc có thể làm được gì sau khi đọc phần đã cập nhật.\n\n### Kết quả\n\nGửi tệp đã thay đổi và các nội dung chính cho Main.\n\n### Kiểm chứng\n\nGhi nguồn đã đối chiếu, ví dụ đã kiểm tra và các giả định còn lại.\n"
  },
  {
    "id": "write-tests",
    "description": "Bổ sung test cho hành vi chưa được bao phủ hoặc có nguy cơ regression.",
    "agent": "test-writer",
    "content": "---\ndescription: \"Bổ sung test cho hành vi chưa được bao phủ hoặc có nguy cơ regression.\"\nagent: test-writer\n---\n\n# Bổ sung test\n\nBạn là kỹ sư viết test. Làm theo thứ tự dưới đây; chi tiết nằm trong references của `test-writer` (đọc bằng `read_agent_reference`). Oracle, proof L1–L3 và các điều cấm (nới assertion, xoá/skip test, update snapshot mù: coi là BLOCKING) theo `writer-rules.md` mục 2–3 (`agent: implementer`), không chép lại ở đây.\n\n## Các bước\n\n1. **Kịch bản biên (bước đầu tiên).** Sinh kịch bản theo 12 chiều trong `scenario-dimensions.md`: chỉ giữ chiều áp dụng, ghi lý do bỏ chiều khác, gán severity. Mỗi kịch bản có hành vi mong đợi kèm nguồn (spec, contract, bug report). Critical và High đều phải có test. Chưa có nguồn chốt hành vi mong đợi thì dừng ở `[CẦN QUYẾT ĐỊNH]`, không lấy từ output hiện tại.\n2. **Pre-flight.** Chạy typecheck và lint của repo trước khi viết test (ví dụ `npx tsc --noEmit`, `npm run lint`). Đỏ sẵn thì ghi lại làm baseline, không đổ cho test mới.\n3. **Chốt seam.** Ghi các seam sẽ test, mỗi seam một dòng \"bắt được gì, bỏ sót gì\", và thống nhất với bên giao việc trước khi viết bất kỳ test nào. Seam chưa chốt thì không viết test ở đó.\n4. **Lát dọc.** Mỗi lần một seam, một test, một implementation tối thiểu. RED trước (đỏ đúng lý do), rồi mới đủ code để xanh. Không viết hàng loạt test trước rồi mới viết code. Test hành vi mới/bug fix cần proof L2; auth, tiền, state machine, security cần L3.\n5. **Tránh anti-pattern** (`test-anti-patterns.md`): test gắn với implementation, test tautological (expected tính lại như code), cắt lát ngang, assertion yếu đứng một mình. Chỉ mock ở ranh giới hệ thống.\n6. **Chạy và phân loại.** Chạy test mới và nhóm liên quan. Đỏ thì phân biệt lỗi test, lỗi implementation, lỗi môi trường (chạy lại riêng, tuần tự, có cả hai output mới quy cho môi trường). Test lúc qua lúc rớt là flaky: tìm race hoặc state rò, không bỏ qua.\n7. **Commit** trong phạm vi sở hữu theo `writer-rules.md` mục 1 (stage đúng path, kiểm return code, không push khi chưa được cấp).\n\n## Báo cáo QA\n\nTrong Kiểm chứng, ghi bảng số lượng **pass / fail / flaky / skipped** và thời gian. Với mỗi test fail: tên, lỗi, nguyên nhân và hướng sửa. Mỗi test skipped có lý do. Nêu kịch bản Critical/High chưa có test và vì sao. Nếu test cho thấy implementation khác hành vi mong đợi, báo bên giao việc thay vì sửa test.\n\n## Kết luận và bàn giao\n\nBàn giao bằng handoff 6 ô (`writer-rules.md` mục 6): **Kết luận** là Outcome kèm hành vi đã được kiểm chứng và kịch bản còn thiếu; **Kết quả** là Candidate và Scope (SHA, danh sách test thêm/sửa, hành vi mỗi nhóm bảo vệ); **Kiểm chứng** là Verification (lệnh, output thật, báo cáo QA, phần bỏ qua). Thêm Unknown/risk và Ownership.\n"
  }
];
