// LaTeX as one readable line of plain text, for places that show text only (the link preview card): Greek
// letters and common signs become characters, simple powers and indices move up and down, the rest keeps its
// letters. Not a renderer: what it does not know stays as the command's name.

const SIGNS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι',
  kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ',
  chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ',
  Psi: 'Ψ', Omega: 'Ω', times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠',
  ne: '≠', approx: '≈', equiv: '≡', sim: '∼', propto: '∝', infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂',
  nabla: '∇', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔', implies: '⇒', iff: '⇔', land: '∧', lor: '∨',
  neg: '¬', oplus: '⊕', mid: '|', ldots: '…', cdots: '…', dots: '…', quad: ' ', qquad: ' ', left: '', right: '', displaystyle: '',
}
const UP = new Map([...'0123456789+-=()ni'].map((c, i) => [c, [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ'][i]]))
const DOWN = new Map([...'0123456789+-=()aeijnorx'].map((c, i) => [c, [...'₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑᵢⱼₙₒᵣₓ'][i]]))

const script = (body: string, mark: '^' | '_') => {
  const text = body.replace(/\s+/g, '')
  const map = mark === '^' ? UP : DOWN
  if (text && [...text].every((c) => map.has(c))) return [...text].map((c) => map.get(c)).join('')
  return [...text].length > 1 ? `${mark}(${body.trim()})` : mark + text
}
const group = (s: string) => (/^[\p{L}\p{N}]*$/u.test(s.trim()) ? s.trim() : `(${s.trim()})`)

export function latexToText(latex: string): string {
  let s = latex
    .slice(0, 2000)
    .replace(/\\(?:begin|end)\{[^{}]*\}/g, ' ')
    .replace(/\\\\|&/g, ' ')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\([{}])/g, (_, c: string) => (c === '{' ? '\u0001' : '\u0002'))
  // innermost braces first, so that a nested one is plain text when its turn comes
  for (let i = 0; i < 12; i++) {
    const next = s
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a: string, b: string) => `${group(a)}/${group(b)}`)
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a: string) => `√${group(a)}`)
      .replace(/\\(?:text|textbf|mathrm|mathbf|mathit|mathcal|mathbb|operatorname|boldsymbol)\s*\{([^{}]*)\}/g, '$1')
      .replace(/([\^_])\{([^{}\\]*)\}/g, (_, m: '^' | '_', body: string) => script(body, m))
      .replace(/\\([A-Za-z]+)(\s*)/g, (all, name: string, space: string) => (name in SIGNS ? SIGNS[name] + (SIGNS[name] ? space && ' ' : '') : all))
    if (next === s) break
    s = next
  }
  return s
    .replace(/([\^_])([0-9A-Za-z+-])/g, (_, m: '^' | '_', c: string) => script(c, m))
    .replace(/\\([A-Za-z]+)/g, '$1')
    .replace(/[{}\\]/g, '')
    .replace(/\u0001/g, '{')
    .replace(/\u0002/g, '}')
    .replace(/\s+/g, ' ')
    .trim()
}
