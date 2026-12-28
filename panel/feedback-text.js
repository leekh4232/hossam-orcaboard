// @ts-check
// 「불편한 점 보내기」에 보일 글. 문구는 공통 규격(hossam-repo-sync의 docs/feedback-spec.md)을 따른다
import { tr } from './i18n.js'

/** @typedef {import('../src/feedback').FeedbackState} FeedbackState */
/** @typedef {import('../src/feedback').FeedbackPage} FeedbackPage */
/** 글이나, 누르면 그 페이지를 여는 링크 @typedef {string | { page: FeedbackPage, text: string }} Part */

/** @type {Part[]} */
const MAYBE = [tr`이미 등록됐을 수 있습니다. 다시 보내면 같은 이슈가 두 개 생길 수 있으니 먼저 `, { page: 'issues', text: tr`이슈 목록` }, tr`을 확인하세요.`]

const PHASES = {
  checking: tr`GitHub 로그인을 확인하는 중…`,
  login: tr`브라우저에서 로그인을 마치기를 기다리는 중…`,
  posting: tr`GitHub에 보내는 중…`
}

/** @param {FeedbackState} state @returns {Part[]} */
export function statusParts({ phase, result, draft }) {
  if (phase !== 'idle') return [PHASES[phase]]
  if (!result) return draft.uncertain ? [tr`지난번에 보낸 글의 결과를 받지 못했습니다. `, ...MAYBE] : []
  switch (result.kind) {
    case 'sent':
      return [tr`보냈습니다. `, { page: 'issue', text: tr`이슈 #${result.issue.number} 보기` }]
    case 'unknown':
      return [`${result.message} `, ...MAYBE]
    case 'failed':
      return [tr`${result.message} 쓴 글은 그대로 있습니다.`]
    case 'signedOut':
      return [
        tr`${result.removed ? tr`이 컴퓨터의 로그인 정보를 지웠습니다.` : tr`이 컴퓨터의 자격 증명 저장소에서 로그인 정보를 지우지 못했습니다.`} 앱에 준 허용까지 거두려면 `,
        { page: 'revoke', text: tr`GitHub 설정` },
        tr`에서 해제하세요.`
      ]
  }
}

/** @param {FeedbackState} state */
export function accountText({ signedIn, saved }) {
  if (signedIn === null) return tr`GitHub 로그인 확인 중`
  if (!signedIn) return tr`GitHub 로그인 안 됨 (전송할 때 로그인)`
  return saved ? tr`GitHub 로그인됨` : tr`GitHub 로그인됨 (앱을 끄면 로그아웃)`
}

/**
 * 브라우저가 어디에서 열렸는지. 다른 기기에서 이 화면을 보고 있으면 그 기기에서 주소를 열어도 된다
 * @param {FeedbackState} state @param {boolean} [copied] 이 코드를 클립보드에 복사했는지
 */
export function whereText({ code, computer }, copied = false) {
  if (!code) return ''
  const opened = code.opened ? tr`로그인 페이지는 「${computer}」의 브라우저에 열립니다.` : tr`「${computer}」에서 브라우저를 열지 못했습니다.`
  return tr`${copied ? tr`「${computer}」의 클립보드에 코드를 복사했습니다. ` : ''}${opened} 다른 브라우저나 기기에서 ${code.url} 을 직접 열어 코드를 입력해도 됩니다.`
}
