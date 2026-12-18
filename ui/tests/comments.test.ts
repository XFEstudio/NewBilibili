import { describe, expect, it } from 'vitest'
import { commentSubmission, commentText, quoteDraft, replyPrefix, type VideoComment } from '../src/commentText'

const root = '987654321123456789'
const comment: VideoComment = {
  id: '987654321123456790', parent: root, mid: 7, name: '小明', avatar: '', text: '原文内容', time: 100, likes: 2,
}
const target = {root, comment}

describe('comment threads', () => {
  it('sends top-level posts with no thread IDs and root replies with equal IDs', () => {
    expect(commentSubmission(44, ' 新评论 ')).toEqual({aid: 44, text: '新评论'})
    const direct = {root, comment: {...comment, id: root, parent: null}}
    expect(replyPrefix(direct)).toBe('')
    expect(commentSubmission(44, ' 新回复 ', direct)).toEqual({aid: 44, text: '新回复', root, parent: root})
  })

  it('preserves both large IDs and mentions the selected child only once', () => {
    const nested = {aid: 44, root, parent: comment.id, text: '回复 @小明 :我同意'}
    expect(commentSubmission(44, '我同意', target)).toEqual(nested)
    expect(commentSubmission(44, nested.text, target)).toEqual(nested)
  })

  it('uses parent IDs for quote lookup, with a name hint even if the parent is not loaded', () => {
    const parent = '987654321123456791'
    expect(commentText({...comment, parent, text: '回复 @原来的名字 :内容'}, root))
      .toEqual({parent, name: '原来的名字', body: '内容'})
    expect(commentText({...comment, parent, text: '回复@名字： 内容'}, root))
      .toEqual({parent, name: '名字', body: '内容'})
    expect(commentText({...comment, parent, text: '无前缀'}, root))
      .toEqual({parent, name: '', body: '无前缀'})
    expect(commentText({...comment, text: '回复 @某人 :普通文字'}, root).body).toBe('回复 @某人 :普通文字')
  })

  it('quotes the selected content with an editable, Unicode-safe excerpt', () => {
    expect(commentSubmission(44, quoteDraft(target) + '新内容', target).text).toBe('回复 @小明 :「原文内容」\n新内容')
    const long = {...comment, parent: '5', text: '回复 @小红 :开头\n' + '😀'.repeat(200)}
    expect(quoteDraft({root, comment: long})).toBe('「开头 ' + '😀'.repeat(117) + '…」\n')
  })
})
