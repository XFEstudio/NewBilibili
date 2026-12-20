export interface VideoComment {
  id: string
  mid: number
  name: string
  avatar: string
  text: string
  time: number
  likes: number
  liked?: boolean
  images?: string[]
  emotes?: Record<string, string>
  parent?: string | null
  replyCount?: number
  preview?: VideoComment[]
}

export type ReplyTarget = {root: string; comment: VideoComment}

// Use IDs for the relationship. The name in the message may have changed since posting.
export function commentText(comment: VideoComment, root: string) {
  const parent = comment.parent && comment.parent !== root ? comment.parent : undefined
  const prefix = parent && /^回复\s*@([^:：\n]{1,64})[:：]\s*/.exec(comment.text)
  return {
    parent,
    name: prefix ? prefix[1].trim() : '',
    body: prefix ? comment.text.slice(prefix[0].length) || comment.text : comment.text,
  }
}

export function quoteDraft({comment, root}: ReplyTarget) {
  const chars = Array.from(commentText(comment, root).body.replace(/\s+/g, ' '))
  const excerpt = chars.slice(0, 120).join('') + (chars.length > 120 ? '…' : '')
  return '「' + excerpt + '」\n'
}

export function replyPrefix(target?: ReplyTarget) {
  return target && target.root !== target.comment.id ? '回复 @' + target.comment.name + ' :' : ''
}

export function commentSubmission(aid: number, draft: string, target?: ReplyTarget) {
  const body = draft.trim()
  if (!target) return {aid, text: body}
  const prefix = replyPrefix(target)
  return {
    aid, root: target.root, parent: target.comment.id,
    text: body.startsWith(prefix) ? body : prefix + body,
  }
}
