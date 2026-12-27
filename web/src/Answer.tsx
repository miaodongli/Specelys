import { Fragment, memo, useEffect, useState, type ReactNode } from 'react'
import { Check, CopySimple } from '@phosphor-icons/react'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'
import { ProjectLink, LinkedText } from './ProjectLink'
import './answer.css'

function safeLink(href: string) {
  if (!/^https?:\/\//i.test(href) || /[\s\\\x00-\x1f\x7f]/.test(href)) return
  try {
    const url = new URL(href)
    if (url.hostname && !url.username && !url.password) return url.href
  } catch {
    // Invalid and incomplete links remain plain text.
  }
}

const CodeBlock = memo(function CodeBlock({ text, lang }: { text: string; lang?: string }) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const reset = window.setTimeout(() => setNotice(''), 2000)
    return () => window.clearTimeout(reset)
  }, [notice])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('已复制')
    } catch {
      setNotice('请手动复制')
    }
  }

  return (
    <div className="answer-code">
      <div className="answer-code-bar">
        <span>{lang?.trim().split(/\s+/, 1)[0] || '代码'}</span>
        <button type="button" onClick={copy} aria-label="复制代码">
          {notice === '已复制' ? <Check /> : <CopySimple />}
          <span role="status">{notice || '复制'}</span>
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  )
})

function cells(row: Tokens.TableCell[]) {
  return row.map((cell, index) => {
    const Cell = cell.header ? 'th' : 'td'
    return (
      <Cell
        key={index}
        scope={cell.header ? 'col' : undefined}
        style={{ textAlign: cell.align || 'left' }}
      >
        {content(cell.tokens)}
      </Cell>
    )
  })
}

// Only lexer tokens become React nodes. Never insert HTML or load media supplied by a model.
function content(tokens: Token[], insideLink = false): ReactNode {
  return tokens.map((input, index) => {
    const token = input as MarkedToken
    const nested = () =>
      'tokens' in token && token.tokens ? content(token.tokens, insideLink) : input.raw
    switch (token.type) {
      case 'space':
      case 'def':
        return null
      case 'heading': {
        const Heading = (['h2', 'h3', 'h4', 'h5', 'h6'] as const)[token.depth - 1] ?? 'h6'
        return <Heading key={index}>{nested()}</Heading>
      }
      case 'paragraph':
        return <p key={index}>{nested()}</p>
      case 'blockquote':
        return <blockquote key={index}>{nested()}</blockquote>
      case 'hr':
        return <hr key={index} />
      case 'br':
        return <br key={index} />
      case 'strong':
        return <strong key={index}>{nested()}</strong>
      case 'em':
        return <em key={index}>{nested()}</em>
      case 'del':
        return <del key={index}>{nested()}</del>
      case 'list':
        return token.ordered ? (
          <ol key={index} start={token.start === '' ? 1 : token.start}>
            {content(token.items)}
          </ol>
        ) : (
          <ul key={index}>{content(token.items)}</ul>
        )
      case 'list_item':
        return <li key={index}>{nested()}</li>
      case 'checkbox':
        return <input key={index} type="checkbox" checked={token.checked} disabled />
      case 'code':
        return <CodeBlock key={index} text={token.text} lang={token.lang} />
      case 'codespan':
        return insideLink ? (
          <code key={index}>{token.text}</code>
        ) : (
          <ProjectLink code key={index} raw={token.text} label={token.text}>
            <code>{token.text}</code>
          </ProjectLink>
        )
      case 'table':
        return (
          <div key={index} className="answer-table" tabIndex={0} role="region" aria-label="表格">
            <table>
              <thead>
                <tr>{cells(token.header)}</tr>
              </thead>
              <tbody>
                {token.rows.map((row, i) => (
                  <tr key={i}>{cells(row)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      case 'link': {
        const href = safeLink(token.href)
        const label = content(token.tokens, true)
        if (insideLink) return label
        if (!href)
          return (
            <ProjectLink key={index} raw={token.href} label={token.text}>
              {label}
            </ProjectLink>
          )
        return (
          <a
            key={index}
            href={href}
            title={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
          >
            {label}
          </a>
        )
      }
      case 'image': {
        const label = token.text || '查看图片'
        // A picture in the project is opt-in, just like a file link.
        return insideLink ? (
          label
        ) : (
          <ProjectLink key={index} raw={token.href} label={label}>
            {label}
          </ProjectLink>
        )
      }
      case 'text':
        return token.tokens ? (
          <Fragment key={index}>{nested()}</Fragment>
        ) : insideLink ? (
          token.text
        ) : (
          <LinkedText key={index} text={token.text} />
        )
      case 'escape':
      case 'html':
        return token.text
      default:
        return input.raw
    }
  })
}

export const Answer = memo(function Answer({ text }: { text: string }) {
  try {
    const tokens = marked.lexer(text, { gfm: true, breaks: true })
    return <div className="answer">{content(tokens)}</div>
  } catch {
    return <div className="answer answer-plain">{text}</div>
  }
})
