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

필요할 때만 더 적는 것:

```js
export default {
  api: 1, name: "my-module",
  tools: {                                   // 도구마다 다르게 다룰 것
    my_change: { deadlineMs: 90_000,         // 본체가 기다려 줄 시간(기본 40초, 최대 300초)
                 quiet: true,                // 결과에 다른 소식이나 남은 목록을 붙이지 않음(결과를 그대로 읽어 줘야 하는 도구)
                 noRetry: true },            // 응답이 없어도 Claude 가 스스로 다시 부르지 않게 함
  },
  async setup({ options, host }) {           // 시작할 때 한 번. 돌려준 값이 register 의 state 가 된다
    if (!host.allowPrompt) return { off: "allowPrompt 가 꺼져 있음" };   // 켜지 않는 까닭을 로그에 남기고 빠진다
    return { waiting: new Map() };
  },
  register({ server, z, text, options, state }) { /* … */ },
};
```

`host` 로 받는 것: `allowPrompt`(지시 보내기가 켜졌는지), `herdr(args, ms)`(이 컴퓨터의 herdr 명령), `screen(칸, 줄 수)`(가림 처리한 칸 화면), `redact(글)`(토큰과 비밀값 가리기), `risks(글)`(본체가 승인 창에서 쓰는 위험 종류), `saysNo(대답)`(하지 말라는 대답인지).

- `tools` 를 적지 않은 모듈의 도구는 모두 `noRetry` 로 봅니다.
- `setup` 이 5초 안에 끝나지 않거나 오류가 나면 그 모듈만 건너뜁니다.
- `z` 는 본체가 건네주는 것을 씁니다. 모듈은 본체의 다른 파일을 직접 불러오지 않습니다.
- `register` 는 요청마다 불립니다. 도구 등록만 하고, 준비나 기억할 것은 `setup` 에 둡니다.
- 불러오지 못한 모듈은 로그에 이유를 남기고 건너뜁니다. 서버와 나머지 도구는 그대로 돕니다.
- 본체 도구와 이름이 겹치면 본체 도구가 남습니다.
- 읽기 전용 주소(`/ro/…`)에는 붙지 않습니다.
- 모듈은 서버와 같은 권한으로 돕니다. 믿을 수 있는 코드만 적으세요. 설정을 바꾼 뒤에는 서버를 재시작합니다.
