// The user guide: short, by task, in the dashboard's language.

import { useEffect } from 'react';
import { useI18n } from './i18n.ts';

type Section = { title: string; items: string[] };

const KO: Section[] = [
  { title: '처음 시작', items: [
    '프로젝트 선택: 위쪽 목록에서 고르거나 "+ 새 프로젝트" / "git으로"(주소로 받아오기).',
    '"시작하기" → 새 프로젝트면 목표를 적고, 기존 프로젝트면 "프로젝트 파악하기"로 짧은 브리핑을 받습니다.',
    '팀 설정 편집 → 역할 → "AI 초안 만들기"로 프로젝트 규칙과 스킬을 제안받고 맞는 것만 적용합니다.',
    '팀 설정의 config.json에 검증 명령을 넣어 두세요. 예: "verify": ["npm run check"]',
  ] },
  { title: '설계와 할 일', items: [
    '"할 일" → "AI로 설계하기": 목표와 방향을 적으면 단계별 체크리스트를 만들어 줍니다. 저장해야 반영됩니다.',
    '항목의 [시작]은 그 요청으로 실행합니다. 실행이 "완료"로 끝나면 자동으로 체크됩니다.',
    '"진행 중"으로 남으면 사유가 표시됩니다. 남은 것을 확인하고 직접 체크하세요. 다시 [시작]하면 처음부터 다시 합니다.',
    '항목을 펼쳐 메모를 남길 수 있습니다. 실행이 확인하지 못한 것은 메모에 자동으로 붙습니다.',
    '자동 진행: 할 일 → "자동 진행"으로 남은 항목을 순서대로 맡깁니다. 원하는 항목만 골라 맡길 수 있고, 계획 승인·질문 답변·완료 후 커밋·푸시까지 합니다. "끝까지 진행"을 켜면 끝나지 않은 항목은 메모에 정리하고 다음으로 넘어가며, 사용량 한도에 걸리면 초기화 시각에 알아서 이어서 합니다. 대화창 위 막대에서 진행 상황을 보고 멈출 수 있습니다.',
  ] },
  { title: '요청하기', items: [
    '한 요청에 한 가지 일. 크면 나눠서 보내는 편이 리뷰와 되돌리기가 쉽습니다.',
    '여러 파일을 바꾸는 일은 계획을 먼저 보여 줍니다. ⚠ 표시가 있으면 조건을 붙이세요.',
    '조건은 아래 입력창에 적어 보냅니다(예: "진행해. 단 앱 쪽만, 마이그레이션은 만들지 마"). 중지 버튼은 누르지 않습니다.',
    '"앞으로 ~로 하자"처럼 보내면 메모 제안이 됩니다. 결과에서 승인하면 이후 모든 실행에 적용됩니다.',
  ] },
  { title: '결과 읽기', items: [
    '맨 위 한 줄: 결과 상태와 검사 통과 여부.',
    '"다음 행동": 지금 할 일을 버튼으로 보여 줍니다(커밋, 리뷰 지적 보기, 남은 확인을 할 일에 남기기 등).',
    '한 일 → 요구사항 체크(✓ 완료, ? 확인 못 함, ✕ 안 됨, 누르면 근거) → 확인 못 한 것. 재작업 기록과 세부 정보는 접혀 있습니다.',
    '조사 결과는 "한눈에 보기"와 "다음에 할 일"이 먼저 나옵니다. [요청하기]는 입력창에 채우고, [할 일에 추가]는 목록에 넣습니다.',
  ] },
  { title: '커밋과 되돌리기', items: [
    '"커밋" → 파일을 고르고 메시지를 확인한 뒤 "커밋하고 푸시". 메시지는 builder가 커밋 규칙대로 미리 써 둡니다.',
    '대화로 "커밋해줘"라고 보내면 규칙에 맞는 메시지만 써 줍니다. 실제 커밋은 [커밋] 버튼으로 합니다.',
    '비밀 파일(.env, keystore, google-services.json 등)은 커밋할 수 없습니다. 따로 옮기세요.',
    '결과가 마음에 들지 않으면 "되돌리기 미리 보기" → "되돌리기"로 그 실행의 변경을 취소합니다.',
    '원격 DB(Supabase 등) 적용과 실기기 확인은 하네스가 하지 않습니다. 직접 하고 할 일에 체크하세요.',
    '위쪽 브랜치 표시: 커밋 안 한 파일 수(변경 n)와 푸시 안 한 커밋 수(↑n). 마우스를 올리면 자세히 보입니다.',
  ] },
  { title: '직접 확인과 문서', items: [
    '"직접 확인": 실행이 스스로 확인하지 못한 것(실기기, 운영 서비스 등)이 자동으로 모입니다. 폰으로 테스트하면서 됨 / 안 됨 / 건너뛰기로 표시하세요.',
    '"안 됨"에 상황을 적어 두고 [수정 요청 만들기]를 누르면 입력창에 요청이 채워집니다. 여러 개를 모아 한 번에 보낼 수도 있습니다.',
    '처음 열면 "지난 실행에서 확인 못 한 것 가져오기"로 예전 실행의 항목도 불러올 수 있습니다.',
    '"문서": 프로젝트의 README와 docs 문서를 바로 읽습니다. Mermaid 흐름도는 그림으로 보입니다.',
    '"미리보기": 프로젝트를 띄워 봅니다(Expo는 QR, 웹은 주소). 종류를 자동으로 찾고, 다르면 config.json에 "preview": { "command": "..." }를 넣습니다.',
    '"폰에서 보기": Tailscale(개인 무료)을 PC와 폰에 깔고 켜면, 밖에서도 폰으로 이 대시보드를 엽니다. 처음 한 번 연결 코드를 입력합니다.',
    '리뷰 제안은 [할일에 추가]로 쌓아 두거나 [무시]할 수 있습니다. 바로 다음 요청으로 보내면 제안이 다시 제안을 낳기 쉽습니다.',
  ] },
  { title: '문제가 생기면', items: [
    '로그인 만료(auth): 터미널에서 codex login 또는 claude의 /login 후 "이어서 하기".',
    '사용량 한도: 한도가 풀린 뒤 "이어서 하기". Codex가 거의 찼으면 Claude로 자동 전환될 수 있습니다.',
    '이상하게 오래 걸리거나 반복 실패하면 실행의 이벤트를 저장해 개발자에게 보내 주세요.',
  ] },
];

const EN: Section[] = [
  { title: 'Getting started', items: [
    'Pick a project at the top, or "+ New project" / "git" (clone from a URL).',
    '"Start" → for a new project write the goal; for an existing one, "Survey the project" gives a short briefing.',
    'Edit team → Roles → "AI draft" proposes project rules and skills; apply only what fits.',
    'Put the project\'s check in config.json, for example "verify": ["npm run check"].',
  ] },
  { title: 'Design and to-dos', items: [
    '"To-dos" → "Design with AI": write the goal and direction, get an ordered checklist, then save it.',
    '[Start] on an item runs its request. A completed run ticks it off.',
    'An item left in progress says why; check what is left and tick it yourself. Starting it again starts over.',
    'Open an item to keep a memo; what a run could not verify is added to it.',
    'Autopilot: To-dos → "Autopilot" runs the open items in order, approving plans, answering questions safely and committing (and pushing) each completed item. It stops at a run that does not complete; the bar above the chat shows progress and has Stop.',
  ] },
  { title: 'Asking', items: [
    'One task per request; smaller requests are easier to review and revert.',
    'Changes across several files show a plan first. If it has ⚠ lines, add conditions.',
    'Type conditions in the box below ("go ahead, app only, no migrations"). Do not press Stop.',
    '"From now on ..." becomes a memory suggestion; approve it in the result to apply it to every run.',
  ] },
  { title: 'Reading a result', items: [
    'The top line: how it ended and which checks passed.',
    '"Next": buttons for what to do now (commit, see review findings, keep what is left in the to-dos, ...).',
    'What was done → requirements (✓ done, ? unverified, ✕ not done; click for evidence) → what is left. Redo history and details are folded.',
    'Investigations show "At a glance" and "Next steps" first. [Ask for it] fills the box; [Add to to-dos] adds an item.',
  ] },
  { title: 'Commit and revert', items: [
    '"Commit" → pick files, check the message, "Commit and push". The builder drafts the message to the commit rules.',
    'Asking "commit this" in the chat only drafts a message to the rules; the Commit button makes the commit.',
    'Secrets (.env, keystores, google-services.json, ...) cannot be committed; move them another way.',
    'To undo a run\'s changes: "Preview revert" → "Revert".',
    'Applying to a remote database and checking on real devices is up to you; tick the to-do when done.',
    'The branch chip at the top: files not committed (n changed) and commits not pushed (↑n). Hover for details.',
  ] },
  { title: 'Hand checks and documents', items: [
    '"Hand checks" collects what runs could not check themselves (a real phone, the live service). Mark each one works / did not work / skip while you test.',
    'Write what happened on a failed one and press [Ask for a fix]: the request fills the composer. Several can go in one request.',
    'The first time, "Bring in what earlier runs left unchecked" adds the older runs too.',
    '"Docs" reads the project README and docs/ files; Mermaid diagrams are drawn.',
    '"Preview" starts the project for a look (a QR for Expo, an address for the web). It finds the kind by itself; otherwise put "preview": { "command": "..." } in config.json.',
    '"Phone access": with Tailscale (free for personal use) on the PC and the phone, the phone opens this dashboard from anywhere. Pair it once with a code.',
    'Review suggestions can go to the to-do list or be ignored. Sending them straight back as a request tends to produce more suggestions.',
  ] },
  { title: 'When something goes wrong', items: [
    'Login expired (auth): run codex login or /login in claude, then "Resume".',
    'Usage limit: resume after it resets. Near Codex\'s limit, Claude may take over automatically.',
    'Unusually slow or repeated failures: save the run\'s events and send them to the developer.',
  ] },
];

export function HelpPanel({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n();
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const sections = lang === 'ko' ? KO : EN;
  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel help-panel" role="dialog" aria-modal="true" aria-label={t('helpTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head"><h2>{t('helpTitle')}</h2><button className="ghost push" onClick={onClose}>{t('close')}</button></header>
        <div className="todo-body help-body">
          {sections.map(section => (
            <div key={section.title} className="help-section">
              <h3>{section.title}</h3>
              <ul>{section.items.map((item, index) => <li key={index}>{item}</li>)}</ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
