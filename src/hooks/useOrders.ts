import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type {
  ClientOrderBase,
  ClientOrderListItem,
  ClientOrderCreated,
  ClientOrderDetail,
  CreateOrderDto,
  UpdateOrderDto,
  CreateOrderReturnDto,
  OrderReturn,
  DeliveryQueueOrderItem,
  PaginatedResponse,
  InvoicePaidLine,
} from '../types/api'

/** Query params accepted by GET /orders. */
export interface OrdersQuery {
  clientId?: string
  status?: string
  page?: number
  limit?: number
  search?: string
}

const ordersKey = (params?: OrdersQuery) => ['orders', params ?? {}] as const

/**
 * List orders (paginated).
 * @param params - clientId / status / pagination filters
 * @returns React Query result of PaginatedResponse<ClientOrderListItem>
 * GET /orders
 */
export function useOrders(params?: OrdersQuery) {
  return useQuery({
    queryKey: ordersKey(params),
    queryFn: async () => {
      const res = await api.get<PaginatedResponse<ClientOrderListItem>>('/orders', { params })
      return res.data
    },
  })
}

/** Query params accepted by GET /orders/delivery-queue. */
export interface DeliveryQueueQuery {
  page?: number
  limit?: number
  search?: string
  driverId?: string
  status?: string
  sortBy?: 'createdAt' | 'client' | 'weight' | 'status'
  sortOrder?: 'asc' | 'desc'
}

const deliveryQueueKey = (params?: DeliveryQueueQuery) => ['orders', 'delivery-queue', params ?? {}] as const

/**
 * The "delivery queue" — orders still requiring delivery action (draft/
 * confirmed/partially_delivered), with its OWN pagination/search/filter/
 * sort, entirely independent of useOrders()'s order-history list. See
 * OrdersService.findDeliveryQueue()'s doc comment for exactly which
 * statuses qualify and why.
 * GET /orders/delivery-queue
 */
export function useDeliveryQueue(params?: DeliveryQueueQuery) {
  return useQuery({
    queryKey: deliveryQueueKey(params),
    queryFn: async () => {
      const res = await api.get<PaginatedResponse<DeliveryQueueOrderItem>>('/orders/delivery-queue', { params })
      return res.data
    },
  })
}

/**
 * Fetch one order with client, shipments and bag lines.
 * @param id - order UUID
 * @returns React Query result of ClientOrderDetail
 * GET /orders/:id
 */
export function useOrder(id: string) {
  return useQuery({
    queryKey: ['orders', id],
    queryFn: async () => {
      const res = await api.get<ClientOrderDetail>(`/orders/${id}`)
      return res.data
    },
    enabled: Boolean(id),
  })
}

/**
 * Create an order.
 * @returns mutation accepting CreateOrderDto
 * POST /orders
 */
export function useCreateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreateOrderDto) => {
      const res = await api.post<ClientOrderCreated>('/orders', body)
      return res.data
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['orders'] })
      // Order creation touches client.lastOrderDate / avgOrderDays.
      qc.invalidateQueries({ queryKey: ['clients', data.clientId] })
    },
  })
}

/**
 * Update an order.
 * @returns mutation accepting { id, body: UpdateOrderDto }
 * PATCH /orders/:id — no relations included, scalar columns only
 */
export function useUpdateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateOrderDto }) => {
      const res = await api.patch<ClientOrderBase>(`/orders/${id}`, body)
      return res.data
    },
    onSuccess: (_data, { id }) => {
      qc.invalidateQueries({ queryKey: ['orders'] })
      qc.invalidateQueries({ queryKey: ['orders', id] })
    },
  })
}

/**
 * Force-mark an order as delivered (owner override when driver forgets).
 * @returns mutation accepting the order id (string)
 * PATCH /orders/:id/mark-delivered — no relations included, scalar columns only
 */
export function useMarkOrderDelivered() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await api.patch<ClientOrderBase>(`/orders/${id}/mark-delivered`, {})
      return res.data
    },
    onSuccess: (_data, id) => {
      // Broad ['orders'] invalidation already covers ['orders','delivery-queue',…]
      // (query-key prefix match) — a delivered order must disappear from the
      // queue immediately, same as it updates in the history list.
      qc.invalidateQueries({ queryKey: ['orders'] })
      qc.invalidateQueries({ queryKey: ['orders', id] })
    },
  })
}

/**
 * Correct the date of a delivered order (its invoice and stock exits move too).
 * @returns mutation accepting { id, date: 'YYYY-MM-DD' }
 * PATCH /orders/:id/date — no relations included, scalar columns only
 */
export function useChangeOrderDate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, date }: { id: string; date: string }) => {
      const res = await api.patch<ClientOrderBase>(`/orders/${id}/date`, { date })
      return res.data
    },
    // The date shows up in orders, invoices, statements, balances, stock and
    // every report, so refresh everything rather than list each key.
    onSuccess: () => { qc.invalidateQueries() },
  })
}

/**
 * Return all or part of a delivered order, optionally with a replacement.
 * @returns mutation accepting { id, body: CreateOrderReturnDto }
 * POST /orders/:id/returns
 */
export function useCreateOrderReturn() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: CreateOrderReturnDto }) => {
      const res = await api.post<OrderReturn>(`/orders/${id}/returns`, body)
      return res.data
    },
    // Touches orders, invoices, payments, stock, balances and reports.
    onSuccess: () => { qc.invalidateQueries() },
  })
}

/**
 * Generate (or return existing) invoice for a delivered order.
 * Idempotent: safe to call multiple times — returns the existing invoice if one
 * already exists for the order.
 * @returns mutation accepting the order id (string)
 * POST /orders/:id/invoice
 */
export function useGenerateOrderInvoice() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await api.post(`/orders/${id}/invoice`, {})
      return res.data
    },
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: ['orders', id] })
      qc.invalidateQueries({ queryKey: ['invoices'] })
    },
  })
}

/**
 * Delete a draft order.
 * @returns mutation accepting the order id (string)
 * DELETE /orders/:id
 */
export function useDeleteOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/orders/${id}`)
      return id
    },
    onSuccess: (id) => {
      qc.invalidateQueries({ queryKey: ['orders'] })
      qc.invalidateQueries({ queryKey: ['orders', id] })
    },
  })
}

/** An order as GET /orders?withInvoices=1 returns it: list fields + its live invoice(s). */
export interface OrderWithInvoices extends ClientOrderListItem {
  invoices: {
    id: string
    displayId: string | null
    total: string
    paidAmount: string
    status: 'draft' | 'issued' | 'partially_paid' | 'paid' | 'cancelled'
    lines: InvoicePaidLine[]
  }[]
}

/**
 * Every order dated in [dateFrom, dateTo] (YYYY-MM-DD, both included, order
 * date = createdAt), newest first, with its invoice(s). Walks all pages (the
 * API caps a page at 100). Dashboard -> Order activities.
 * GET /orders?dateFrom&dateTo&withInvoices=1&page&limit=100
 */
export function useAllOrdersInRange(range: { dateFrom: string; dateTo: string }) {
  return useQuery({
    queryKey: ['orders', 'range', range.dateFrom, range.dateTo],
    queryFn: async () => {
      const all: OrderWithInvoices[] = []
      for (let page = 1; page <= 50; page++) {
        const res = await api.get<PaginatedResponse<OrderWithInvoices>>('/orders', {
          params: { dateFrom: range.dateFrom, dateTo: range.dateTo, withInvoices: 1, page, limit: 100 },
        })
        all.push(...res.data.data)
        if (res.data.data.length < 100 || all.length >= res.data.total) break
      }
      return all
    },
  })
}
