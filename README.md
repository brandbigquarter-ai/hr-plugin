# hr-plugin

HR의 월별 퇴직 위험 분석과 브라우저 대시보드 생성을 한 플러그인에서 사용한다.

- `$hr-risk`는 인사 엑셀이나 CSV로 90일 내 자발적 퇴사 위험을 검토할 때 쓴다. 직원별 판단 근거를 담은 HR 상세 엑셀과 팀장용 요약 엑셀을 만든다.
- `$make-dashboard`는 HR 상세 엑셀이 준비됐을 때 쓴다. 필요하면 같은 기준일의 원본 엑셀을 함께 제공해 내부용 `dashboard.html`과 가명 처리된 `dashboard_share.html`을 만든다. 작업에서 부르던 `$make_dashboard`의 등록 이름은 `make-dashboard`다. 입력 파일은 첨부하거나 절대 경로를 적는다.

## Codex에 등록

1. PowerShell에서 이 README가 있는 `hr-plugin` 폴더로 이동해 로컬 마켓플레이스를 추가한다.

   ```powershell
   codex plugin marketplace add .
   ```

2. Codex 데스크톱 앱을 다시 열고 **Plugins → HR Team → hr-plugin → Install**을 선택한다. CLI에서는 `codex plugin add hr-plugin@hr-team`로 설치할 수 있다.
3. 새 Codex 채팅에서 `$`를 입력해 `hr-plugin`에 속한 `hr-risk` 또는 `make-dashboard`를 선택하고 입력 파일을 지정한다.

[Codex 로컬 플러그인 공식 안내](https://developers.openai.com/plugins/build/plugins)
