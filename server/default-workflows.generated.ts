// Sinh từ .utracode/workflows bằng npm run sync:agents.

export const defaultWorkflows = [
  {
    "id": "code-review",
    "description": "Rà soát diff trước khi merge, tập trung vào lỗi hành vi, regression và bằng chứng từ test.",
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
    "content": "---\ndescription: \"Rà soát diff trước khi merge, tập trung vào lỗi hành vi, regression và bằng chứng từ test.\"\nagent: code-reviewer\nteam:\n  - agent: explorer\n    role: Scout tìm call site và lần theo luồng dữ liệu\n    when: phạm vi review rộng và cần khảo sát các luồng liên quan\n  - agent: verifier\n    role: Thử refute các finding của reviewer\n    when: lead đã gom toàn bộ finding Critical, High và Medium vào một batch\n---\n\n# Code review\n\n## Mức độ nghiêm trọng\n\n- **[Critical]** — Có đường dẫn thực tế tới mất dữ liệu, sai quyền truy cập nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.\n- **[High]** — Sai hành vi quan trọng hoặc regression trong tình huống có khả năng xảy ra. Chặn merge.\n- **[Medium]** — Lỗi có tác động cụ thể trong phạm vi giới hạn.\n- **[Low]** — Vấn đề nhỏ với tác động xác định được. Bỏ qua nhận xét thuần sở thích.\n\n## Các bước\n\n1. Xác định base, diff và hành vi cần giữ theo handoff.\n2. Đọc diff cùng điểm vào, call site và test liên quan. Với review rộng, có thể gọi `explorer` để tìm call site và lần theo luồng dữ liệu. Lead tự tìm finding, gán ID và ghi điều kiện xảy ra, hành vi lỗi, tác động và bằng chứng.\n3. Gọi `create_worker` một lần với `agent: \"verifier\"` để gửi toàn bộ finding Critical, High và Medium trong cùng batch. Nếu không có finding Medium trở lên, bỏ qua bước verify. Finding Low không cần đưa vào batch.\n4. Nếu bất đồng với verdict, lead có thể tự kiểm tra thêm một lần. Nếu xác nhận lại finding, ghi bằng chứng và gắn nhãn **đã kiểm chứng**. Với các verdict còn lại, loại `refuted` khỏi báo cáo chính, chỉ ghi số lượng và lý do ngắn ở mục Kiểm chứng. Giữ `uncertain` với nhãn **chưa kiểm chứng** và `confirmed` với nhãn **đã kiểm chứng**. Giới hạn một vòng gọi `verifier` cho mỗi lần review.\n5. Sắp xếp finding theo severity. Nêu hành vi quan trọng chưa kiểm chứng nếu điều đó ảnh hưởng đến kết luận.\n\n## Kết luận và bàn giao\n\nTrả kết quả cho Main. Kết luận **Yêu cầu sửa** khi có finding Critical hoặc High với verdict `confirmed` hoặc do lead tự xác nhận bằng bằng chứng. Nếu thiếu bằng chứng về hành vi quan trọng và chưa đủ căn cứ yêu cầu sửa, kết luận **Chưa đủ bằng chứng**. Trong các trường hợp còn lại, ghi **Không có vấn đề chặn merge trong phạm vi đã review**.\n\n### Kết luận\n\nGhi kết luận đã chọn và lý do ngắn gọn.\n\n### Kết quả\n\nVới mỗi finding, ghi ID, **[Severity]**, nhãn verify, vị trí `tệp:dòng`, điều kiện xảy ra, tác động và hướng sửa nếu đã rõ.\n\n### Kiểm chứng\n\nGhi lệnh hoặc phương pháp đã dùng, kết quả quan sát, số finding `refuted` đã loại cùng lý do ngắn và giới hạn của phần review.\n"
  },
  {
    "id": "explore-codebase",
    "description": "Khảo sát kiến trúc của repo hoặc lần theo luồng xử lý của một tính năng.",
    "agent": "explorer",
    "content": "---\ndescription: \"Khảo sát kiến trúc của repo hoặc lần theo luồng xử lý của một tính năng.\"\nagent: explorer\n---\n\n# Khảo sát codebase\n\n## Các bước\n\n1. Đọc hướng dẫn của repo, cấu trúc thư mục và manifest cần thiết để xác định dự án, điểm vào và cách chạy.\n2. Tìm định nghĩa, call site và test bằng tên tính năng hoặc thuật ngữ của repo. Với monorepo, xác định package tham gia và ranh giới giữa các package.\n3. Lần theo một luồng đại diện từ đầu vào đến đầu ra. Ghi nơi dữ liệu được kiểm tra, biến đổi và lưu, nếu có.\n4. Đối chiếu luồng với test, cấu hình hoặc ít nhất một call site khác. Ghi rõ các nhánh chưa xác minh.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nTrả lời trực tiếp câu hỏi của Main và nêu phạm vi đã khảo sát.\n\n### Kết quả\n\nGửi bản đồ luồng hoặc thành phần, kèm vị trí `tệp:dòng` và lý do mỗi vị trí liên quan.\n\n### Kiểm chứng\n\nLiệt kê bằng chứng đã đối chiếu và câu hỏi còn mở.\n"
  },
  {
    "id": "fix-bug",
    "description": "Chẩn đoán và sửa lỗi có triệu chứng rõ ràng, kèm kiểm tra regression.",
    "agent": "bug-fixer",
    "team": [
      {
        "agent": "explorer",
        "role": "Khoanh vùng code",
        "when": "chưa rõ phần code liên quan đến triệu chứng"
      },
      {
        "agent": "test-writer",
        "role": "Viết test tái hiện lỗi",
        "when": "cần regression test tái hiện lỗi trước khi sửa"
      },
      {
        "agent": "code-reviewer",
        "role": "Review bản sửa",
        "when": "bản sửa đã qua kiểm tra và cần review"
      }
    ],
    "content": "---\ndescription: \"Chẩn đoán và sửa lỗi có triệu chứng rõ ràng, kèm kiểm tra regression.\"\nagent: bug-fixer\nteam:\n  - agent: explorer\n    role: Khoanh vùng code\n    when: chưa rõ phần code liên quan đến triệu chứng\n  - agent: test-writer\n    role: Viết test tái hiện lỗi\n    when: cần regression test tái hiện lỗi trước khi sửa\n  - agent: code-reviewer\n    role: Review bản sửa\n    when: bản sửa đã qua kiểm tra và cần review\n---\n\n# Sửa lỗi\n\n## Các bước\n\n1. Đối chiếu hành vi kỳ vọng và thực tế, đầu vào và môi trường. Gọi `explorer` khi chưa rõ phần code liên quan.\n2. Tái hiện lỗi qua đường vào gần với hành vi người dùng. Dùng test sẵn có hoặc gọi `test-writer` khi cần test mới. Xác nhận test đỏ vì đúng lỗi trước khi sửa. Nếu chưa thể tái hiện, ghi điều kiện còn thiếu và bằng chứng hiện có.\n3. Lead xác định nguyên nhân, tự sửa rồi chạy lại để xác nhận test xanh. Chạy thêm các kiểm tra liên quan.\n4. Gọi `code-reviewer` khi cần review bản sửa và ghi kết quả kiểm chứng cuối.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu lỗi đã được xác minh là đã sửa hay còn cần kiểm chứng.\n\n### Kết quả\n\nGửi nguyên nhân, tệp thay đổi và tóm tắt bản sửa cho Main.\n\n### Kiểm chứng\n\nGhi lệnh chạy, kết quả trước và sau nếu có, cùng phần chưa xác minh.\n"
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
    "content": "---\ndescription: \"Triển khai tính năng mới hoặc thay đổi hành vi có chủ đích, kèm test và review.\"\nagent: implementer\nteam:\n  - agent: explorer\n    role: Khảo sát phạm vi thay đổi\n    when: chưa rõ điểm vào hoặc thành phần chịu ảnh hưởng\n  - agent: planner\n    role: Lập kế hoạch triển khai\n    when: thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc\n  - agent: test-writer\n    role: Bổ sung test cho hành vi mới\n    when: tiêu chí nghiệm thu cho hành vi mới cần thêm hoặc sửa test\n  - agent: code-reviewer\n    role: Review diff cuối\n    when: bản triển khai và test đã sẵn sàng để review\n---\n\n# Triển khai tính năng\n\n## Các bước\n\n1. Chốt yêu cầu, phạm vi và tiêu chí nghiệm thu từ handoff. Hỏi Main nếu điểm chưa rõ có thể làm thay đổi hành vi cần bàn giao.\n2. Khảo sát điểm vào, call site, dữ liệu và test liên quan. Gọi `explorer` khi chưa rõ phạm vi ảnh hưởng.\n3. Chỉ gọi `planner` khi thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc. Với thay đổi nhỏ, tự xác định các bước triển khai từ kết quả khảo sát.\n4. Triển khai từng bước nhỏ. Kiểm tra mỗi bước qua điểm vào phù hợp và giữ tương thích với các hành vi ngoài phạm vi handoff.\n5. Gọi `test-writer` để bổ sung test khi hành vi mới chưa được bao phủ. Chạy test theo tiêu chí nghiệm thu và các kiểm tra regression liên quan.\n6. Gọi `code-reviewer` để review diff cuối. Reviewer tự gọi `verifier` khi có finding cần kiểm chứng theo quy trình review. Xử lý phát hiện chặn bàn giao, chạy lại kiểm tra liên quan và nhờ reviewer kiểm tra lại phần sửa nếu có.\n7. Đối chiếu kết quả với tiêu chí nghiệm thu và bàn giao cho Main.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu trạng thái triển khai và tiêu chí nghiệm thu còn vướng, nếu có.\n\n### Kết quả\n\nLiệt kê tệp đã đổi và mô tả hành vi mới hoặc đã thay đổi.\n\n### Kiểm chứng\n\nGhi lệnh kiểm tra, kết quả test và review, cùng phần chưa kiểm chứng.\n"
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
    "content": "---\ndescription: \"Bổ sung test cho hành vi chưa được bao phủ hoặc có nguy cơ regression.\"\nagent: test-writer\n---\n\n# Bổ sung test\n\n## Các bước\n\n1. Xác định điểm vào, đầu ra quan sát được và các trường hợp đã có test.\n2. Chọn lớp test phù hợp. Ưu tiên trường hợp regression, giá trị biên, lỗi hoặc trạng thái thiếu có tác động cụ thể.\n3. Viết test với dữ liệu có thể tái tạo. Kiểm tra kết quả quan sát được bằng assertion đủ cụ thể để phát hiện hành vi sai.\n4. Chạy test mới và nhóm test liên quan. Xem lại các lỗi để phân biệt vấn đề trong test, mã triển khai và môi trường.\n\n## Kết luận và bàn giao\n\n### Kết luận\n\nNêu các hành vi đã được kiểm chứng và trường hợp còn thiếu.\n\n### Kết quả\n\nGửi danh sách test thêm hoặc sửa và hành vi mỗi nhóm test bảo vệ cho Main.\n\n### Kiểm chứng\n\nGhi lệnh chạy, kết quả và giới hạn của môi trường test.\n"
  }
];
