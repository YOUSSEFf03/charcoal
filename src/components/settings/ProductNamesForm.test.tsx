// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const get = vi.fn()
const put = vi.fn()
vi.mock('../../lib/api', () => ({ api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) } }))

import { ProductNamesForm } from './ProductNamesForm'

const products = [{ name: 'ayin white bag', nameAr: '' }, { name: 'de2', nameAr: 'دي ٢' }]
const onToast = vi.fn()

function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><ProductNamesForm onToast={onToast} /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  get.mockResolvedValue({ data: products })
})
afterEach(cleanup)

describe('ProductNamesForm', () => {
  it('shows one Arabic box per product and how many are missing', async () => {
    open()
    expect(await screen.findByLabelText('ayin white bag')).toHaveValue('')
    expect(screen.getByLabelText('de2')).toHaveValue('دي ٢')
    expect(screen.getByText('1 without an Arabic name')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('saves only the changed products', async () => {
    put.mockResolvedValue({ data: [{ name: 'ayin white bag', nameAr: 'عين' }, products[1]] })
    open()
    await userEvent.type(await screen.findByLabelText('ayin white bag'), ' عين ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/settings/product-names', { items: [{ name: 'ayin white bag', nameAr: 'عين' }] }))
    expect(onToast).toHaveBeenCalledWith('Arabic names saved')
    expect(await screen.findByText('All products have an Arabic name')).toBeTruthy()
  })

  it('keeps what was typed when saving fails', async () => {
    put.mockRejectedValue({ error: 'Forbidden' })
    open()
    await userEvent.type(await screen.findByLabelText('ayin white bag'), 'عين')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Forbidden'))
    expect(screen.getByLabelText('ayin white bag')).toHaveValue('عين')
  })
})
