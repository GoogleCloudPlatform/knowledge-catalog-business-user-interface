/* eslint-disable @typescript-eslint/no-explicit-any */
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import DataDomainLinkedProducts from './DataDomainLinkedProducts';
import { getDataProductDetails, setDataProductsDetailTabValue } from '../../features/dataProducts/dataProductsSlice';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockDispatch = vi.fn();
vi.mock('react-redux', async () => {
  const actual = await vi.importActual('react-redux');
  return { ...actual, useDispatch: () => mockDispatch };
});

vi.mock('../../auth/AuthProvider', () => ({
  useAuth: () => ({ user: { token: 'tok', email: 'me@example.com' } }),
}));

vi.mock('../../features/dataProducts/dataProductsSlice', () => ({
  getDataProductDetails: vi.fn((args: any) => ({ type: 'dataProducts/getDataProductDetails', payload: args })),
  setDataProductsDetailTabValue: vi.fn((v: number) => ({ type: 'dataProducts/setDataProductsDetailTabValue', payload: v })),
}));

vi.mock('../DataProducts/DataProducts', () => ({
  DataProductCard: ({ dataProduct, onClick }: any) => (
    <div data-testid="data-product-card" onClick={onClick}>
      {dataProduct.displayName} | owners:{dataProduct.ownerEmails.length} | updated:{dataProduct.updateTime || 'none'}
    </div>
  ),
}));

const store = configureStore({ reducer: { noop: (s = {}) => s } });

const renderIt = (props: any) =>
  render(
    <Provider store={store}>
      <MemoryRouter>
        <DataDomainLinkedProducts {...props} />
      </MemoryRouter>
    </Provider>,
  );

const P1 = 'projects/p/locations/us/dataProducts/sales';
const P2 = 'projects/p/locations/us/dataProducts/secret';
const P3 = 'projects/p/locations/us/dataProducts/gone';

describe('DataDomainLinkedProducts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders readable products as DataProductCards with defaults applied', () => {
    renderIt({ status: 'succeeded', products: [{ name: P1, displayName: 'Sales' }] });
    const card = screen.getByTestId('data-product-card');
    expect(card).toHaveTextContent('Sales');
    expect(card).toHaveTextContent('owners:0');
    expect(card).toHaveTextContent('updated:none');
  });

  it('renders locked placeholders for products with errors', () => {
    renderIt({
      status: 'succeeded',
      products: [
        { name: P1, displayName: 'Sales' },
        { name: P2, error: 'PERMISSION_DENIED' },
        { name: P3, error: 'NOT_FOUND' },
      ],
    });
    expect(screen.getAllByTestId('data-product-card')).toHaveLength(1);
    const locked = screen.getAllByTestId('locked-data-product');
    expect(locked).toHaveLength(2);
    expect(screen.getByText("You don't have access to this data product")).toBeInTheDocument();
    expect(screen.getByText('Data product not found')).toBeInTheDocument();
    expect(screen.getByText(P2)).toBeInTheDocument();
    fireEvent.click(locked[0]);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows the empty state', () => {
    renderIt({ status: 'succeeded', products: [] });
    expect(screen.getByText('No linked data products available')).toBeInTheDocument();
  });

  it('keeps the filter and sort controls in the empty state', () => {
    renderIt({ status: 'succeeded', products: [] });
    expect(screen.getByPlaceholderText('Filter data products')).toBeInTheDocument();
    expect(screen.getByText('Sort by')).toBeInTheDocument();
  });

  it('tolerates a null products list', () => {
    renderIt({ status: 'succeeded', products: null });
    expect(screen.getByText('No linked data products available')).toBeInTheDocument();
  });

  it('shows loading skeletons', () => {
    renderIt({ status: 'loading', products: [] });
    expect(screen.getByTestId('linked-products-loading')).toBeInTheDocument();
    expect(screen.queryByText('No linked data products available')).not.toBeInTheDocument();
  });

  it('shows the same skeletons while idle', () => {
    renderIt({ status: 'idle', products: [] });
    expect(screen.getByTestId('linked-products-loading')).toBeInTheDocument();
  });

  it('shows the failed state', () => {
    renderIt({ status: 'failed', products: [] });
    expect(screen.getByText('Failed to load linked data products.')).toBeInTheDocument();
  });

  describe('filter + sort grid', () => {
    const PRODUCTS = [
      // Name order (Ads, Logistics, Sales) deliberately differs from
      // last-modified order (Sales, Logistics, Ads).
      { name: P1, displayName: 'Sales', description: 'quarterly revenue', updateTime: '2025-06-01T00:00:00Z' },
      { name: P2, displayName: 'Ads', description: 'campaign spend', updateTime: '2025-01-01T00:00:00Z' },
      { name: P3, displayName: 'Logistics', description: 'supply chain', updateTime: '2025-03-01T00:00:00Z' },
    ];
    const cardNames = () =>
      screen.getAllByTestId('data-product-card').map((el) => el.textContent?.split(' |')[0]);

    it('renders the Data Products filter placeholder', () => {
      renderIt({ status: 'succeeded', products: PRODUCTS });
      expect(screen.getByPlaceholderText('Filter data products')).toBeInTheDocument();
    });

    it('sorts by name by default', () => {
      renderIt({ status: 'succeeded', products: PRODUCTS });
      expect(cardNames()).toEqual(['Ads', 'Logistics', 'Sales']);
    });

    it('sorts by last modified, newest first, when asked', () => {
      renderIt({ status: 'succeeded', products: PRODUCTS });

      fireEvent.click(screen.getByText('Sort by'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Last modified' }));

      expect(cardNames()).toEqual(['Sales', 'Logistics', 'Ads']);
    });

    it('falls back to the last name segment when a product has no displayName', () => {
      renderIt({ status: 'succeeded', products: [{ name: P1 }] });
      expect(screen.getByTestId('data-product-card')).toHaveTextContent('sales');
    });

    it('sorts locked products alongside readable ones', () => {
      renderIt({
        status: 'succeeded',
        products: [
          { name: P1, displayName: 'Sales' },
          { name: P2, displayName: 'Ads', error: 'PERMISSION_DENIED' },
        ],
      });

      // Ads sorts first even though it is a locked placeholder.
      const cards = screen.getAllByTestId(/data-product-card|locked-data-product/);
      expect(cards[0]).toHaveAttribute('data-testid', 'locked-data-product');
    });
  });

  it('navigates to the product details page like the products list', () => {
    renderIt({ status: 'succeeded', products: [{ name: P1, displayName: 'Sales', labels: { a: 'b' } }] });
    fireEvent.click(screen.getByTestId('data-product-card'));
    expect(getDataProductDetails).toHaveBeenCalledWith({ dataProductId: P1, id_token: 'tok' });
    expect(setDataProductsDetailTabValue).toHaveBeenCalledWith(0);
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'dataProducts/getDataProductDetails', payload: { dataProductId: P1, id_token: 'tok' } });
    expect(mockNavigate).toHaveBeenCalledWith(`/data-products-details?dataProductId=${encodeURIComponent(btoa(P1))}`);
    const stored = JSON.parse(localStorage.getItem('selectedDataProduct') || '{}');
    expect(stored.name).toBe(P1);
    expect(stored.ownerEmails).toEqual([]);
    expect(stored.labels).toEqual({ a: 'b' });
  });
});
