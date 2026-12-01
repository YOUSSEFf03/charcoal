import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { fetchProductNames, PRODUCT_NAMES_KEY, type ProductName } from '../lib/productNames'

/** Every product with its Arabic name. GET /settings/product-names */
export function useProductNames() {
  return useQuery({ queryKey: PRODUCT_NAMES_KEY, queryFn: fetchProductNames, staleTime: 60_000 })
}

/** Save the changed Arabic names (owner only). PUT /settings/product-names */
export function useSaveProductNames() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (items: ProductName[]) => (await api.put<ProductName[]>('/settings/product-names', { items })).data,
    onSuccess: (data) => {
      qc.setQueryData(PRODUCT_NAMES_KEY, data)
    },
  })
}
