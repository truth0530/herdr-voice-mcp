# 추가 모듈

이 저장소를 고치지 않고 도구를 더 붙이는 방법입니다. 기본은 꺼져 있고, 설정 `extensions` 에 적은 폴더만 시작할 때 한 번 불러옵니다.

```json
"extensions": ["~/my-module"],
"extensionOptions": { "my-module": { "아무 키": "값" } }
```

폴더의 `index.mjs` 가 아래 모양을 내보냅니다.

```js
export default {
  api: 1,               // 연결 규격 번호. 본체의 EXTENSION_API 와 같아야 한다
  name: "my-module",    // 소문자·숫자·- , extensionOptions 의 키
  register({ server, z, text, options }) {
    server.registerTool("my_tool", { description: "…", inputSchema: { q: z.string() } },
      async ({ q }) => text(`받은 말: ${q}`));
  },
};
```

- `z` 는 본체가 건네주는 것을 씁니다. 모듈은 본체의 다른 파일을 직접 불러오지 않습니다.
- `register` 는 요청마다 불립니다. 도구 등록만 하고, 오래 걸리는 준비는 넣지 않습니다.
- 불러오지 못한 모듈은 로그에 이유를 남기고 건너뜁니다. 서버와 나머지 도구는 그대로 돕니다.
- 본체 도구와 이름이 겹치면 본체 도구가 남습니다.
- 읽기 전용 주소(`/ro/…`)에는 붙지 않습니다.
- 모듈은 서버와 같은 권한으로 돕니다. 믿을 수 있는 코드만 적으세요. 설정을 바꾼 뒤에는 서버를 재시작합니다.
