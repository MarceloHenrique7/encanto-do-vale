import { FormEvent, ReactNode, useEffect, useState } from 'react'

export type CustomerUser = {
  id: string
  name: string
  phone: string
  has_password: boolean
}

type CustomerAuthGateProps = {
  children: (
    user: CustomerUser | null,
    updateUser: (user: CustomerUser | null) => void,
    openLogin: () => void,
  ) => ReactNode
}

const guestDraftKey = 'encanto_guest_customer'

export function formatPhone(value: string) {
  const digits = value.replace(/\D/g, '').slice(0, 11)
  if (digits.length <= 2) return digits
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`
}

export function loadGuestCustomer() {
  try {
    const parsed = JSON.parse(localStorage.getItem(guestDraftKey) ?? '{}')
    return {
      name: typeof parsed.name === 'string' ? parsed.name : '',
      phone: typeof parsed.phone === 'string' ? parsed.phone : '',
    }
  } catch {
    return { name: '', phone: '' }
  }
}

export function saveGuestCustomer(customer: { name: string; phone: string }) {
  try {
    localStorage.setItem(
      guestDraftKey,
      JSON.stringify({ name: customer.name, phone: customer.phone }),
    )
  } catch {
    // The order can complete even when the browser blocks local storage.
  }
}

export default function CustomerAuthGate({ children }: CustomerAuthGateProps) {
  const [loading, setLoading] = useState(true)
  const [user, setUser] = useState<CustomerUser | null>(null)
  const [loginOpen, setLoginOpen] = useState(false)
  const [loginPhone, setLoginPhone] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/auth/session')
      .then((response) => response.json())
      .then((data) => {
        setUser(data.authenticated ? data.user : null)
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  function openLogin() {
    const draft = loadGuestCustomer()
    setLoginPhone((current) => current || draft.phone)
    setError('')
    setLoginOpen(true)
  }

  function closeLogin() {
    setLoginOpen(false)
    setError('')
  }

  function completeLogin(data: { user: CustomerUser }) {
    saveGuestCustomer({ name: data.user.name, phone: loginPhone })
    setUser(data.user)
    closeLogin()
  }

  async function loginWithPhone(event: FormEvent) {
    event.preventDefault()
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch('/api/auth/login/phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: loginPhone }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error ?? 'Não foi possível entrar.')
      }
      completeLogin(data)
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível entrar.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      {children(user, setUser, openLogin)}

      {!loading && !user && loginOpen ? (
        <div className="customer-guestOverlay">
          <button
            type="button"
            className="customer-guestBackdrop"
            aria-label="Fechar login"
            onClick={closeLogin}
          />
          <section
            className="customer-guestModal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="login-title"
          >
            <span className="customer-authEyebrow">Entrar</span>
            <h2 id="login-title">Acesse sua conta</h2>
            <p>Informe somente o número cadastrado.</p>
            <form onSubmit={loginWithPhone}>
              <label>
                WhatsApp
                <input
                  value={loginPhone}
                  onChange={(event) =>
                    setLoginPhone(formatPhone(event.target.value))
                  }
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(75) 99999-9999"
                  autoFocus
                />
              </label>
              <button type="submit" disabled={submitting}>
                {submitting ? 'Entrando...' : 'Entrar'}
              </button>
            </form>
            {error ? <p className="customer-authError">{error}</p> : null}
          </section>
        </div>
      ) : null}
    </>
  )
}
