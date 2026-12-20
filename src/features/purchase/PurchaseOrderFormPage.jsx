import React, { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { createPurchaseOrder, getPurchaseOrderById, updatePurchaseOrder, getPoWarehouseOptions, addPoWarehouse, updatePoWarehousePreference } from '@/services/purchaseApi';
import { getSuppliers } from '@/services/purchaseApi';
import { getItems } from '@/services/itemApi';
import SearchableSelect from '@/components/ui/SearchableSelect';
import { PATHS } from '@/routes/paths';
import toast from 'react-hot-toast';
import { BrandedLoader } from '@/components/ui';
import gridStyles from '@/features/purchase/styles/purchaseOrderFormItemGrid.module.scss';


const inp = { padding: '7px 10px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, color: '#374151', fontSize: 13, outline: 'none', width: '100%', boxSizing: 'border-box' };
const label = { fontSize: 11, color: '#64748b', display: 'block', marginBottom: 4, fontWeight: 600, letterSpacing: '0.02em' };

const Field = ({ label: lbl, children, style }) => (
    <div style={style}>
        <label style={label}>{lbl}</label>
        {children}
    </div>
);
const Section = ({ title, children, style }) => (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: '14px 16px', marginBottom: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.05)', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box', ...style }}>
        {title ? (
            <h3 style={{ margin: '0 0 12px', fontSize: 12, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #f3f4f6', paddingBottom: 8 }}>{title}</h3>
        ) : null}
        {children}
    </div>
);
const Grid = ({ cols = 3, children }) => (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 10 }}>{children}</div>
);

const EMPTY_ITEM = { itemId: '', itemName: '', itemCode: '', description: '', hsnCode: '', uom: 'NOS', orderedQty: 1, rate: 0, discountPercent: 0, taxPercent: 18, itemGroup: '', additionalNotes: '' };

const fmt = (n) => parseFloat((n || 0).toFixed(2));

let globalIsSubmitting = false;

const PurchaseOrderWarehouseField = ({
    value, search, setSearch, options, open, setOpen, busy, defaultWarehouse, lastWarehouse, isEdit,
    onSelect, onAdd, onSetDefault, onClearDefault,
}) => {
    const wrapRef = useRef(null);
    const names = [...options];
    if (value && !names.some((name) => name.toLowerCase() === String(value).toLowerCase())) names.unshift(value);
    const term = String(search || '').trim().toLowerCase();
    const filtered = term ? names.filter((name) => name.toLowerCase().includes(term)) : names;
    const exactMatch = names.some((name) => name.toLowerCase() === term);

    useEffect(() => {
        const onDocClick = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [setOpen]);

    return (
        <div ref={wrapRef} style={{ position: 'relative' }}>
            <input
                value={search}
                disabled={busy}
                onChange={(e) => {
                    setSearch(e.target.value);
                    setOpen(true);
                    if (value) onSelect('');
                }}
                onFocus={() => setOpen(true)}
                style={inp}
                placeholder="Search or add warehouse"
            />
            {open && (
                <div style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: 'calc(100% + 4px)', background: '#fff', border: '1px solid #d1d5db', borderRadius: 8, boxShadow: '0 8px 20px rgba(15,23,42,0.08)', maxHeight: 220, overflowY: 'auto' }}>
                    {filtered.map((name) => (
                        <button
                            key={name}
                            type="button"
                            onClick={() => onSelect(name)}
                            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', border: 'none', background: value === name ? '#eff6ff' : '#fff', cursor: 'pointer', fontSize: 13, color: '#1e293b' }}
                        >
                            {name}{defaultWarehouse && defaultWarehouse.toLowerCase() === name.toLowerCase() ? '  · Default' : ''}
                        </button>
                    ))}
                    {!filtered.length && <div style={{ padding: '8px 10px', fontSize: 12, color: '#94a3b8' }}>No matching warehouse</div>}
                    <button
                        type="button"
                        disabled={busy || !term || exactMatch}
                        onClick={() => onAdd(search)}
                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', border: 'none', borderTop: '1px solid #e5e7eb', background: '#f8fafc', cursor: busy || !term || exactMatch ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 700, color: '#2563eb' }}
                    >
                        + Add New Warehouse{term && !exactMatch ? ` "${String(search).trim()}"` : ''}
                    </button>
                </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <button type="button" disabled={busy || !value} onClick={onSetDefault} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: 11, fontWeight: 600, cursor: busy || !value ? 'not-allowed' : 'pointer' }}>Set as Default</button>
                <button type="button" disabled={busy || !defaultWarehouse} onClick={onClearDefault} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: 11, fontWeight: 600, cursor: busy || !defaultWarehouse ? 'not-allowed' : 'pointer' }}>Clear Default</button>
                <span style={{ fontSize: 11, color: '#64748b' }}>
                    {defaultWarehouse ? `Default: ${defaultWarehouse}` : (lastWarehouse && !isEdit ? `Last used: ${lastWarehouse}` : 'No default warehouse')}
                </span>
            </div>
        </div>
    );
};

export default function PurchaseOrderFormPage() {
    const navigate = useNavigate();
    const { id } = useParams();
    const isEdit = !!id;
    const [loading, setLoading] = useState(isEdit);
    const [saving, setSaving] = useState(false);
    const [moreDetailsOpen, setMoreDetailsOpen] = useState(false);
    const [suppliers, setSuppliers] = useState([]);
    const [items, setItems] = useState([]);
    const [warehouseOptions, setWarehouseOptions] = useState([]);
    const [warehousePref, setWarehousePref] = useState({ defaultWarehouse: '', lastWarehouse: '', suggestedWarehouse: '' });
    const [warehouseMenuOpen, setWarehouseMenuOpen] = useState(false);
    const [warehouseSearch, setWarehouseSearch] = useState('');
    const [warehouseBusy, setWarehouseBusy] = useState(false);

    const [header, setHeader] = useState({
        supplierId: '', poDate: new Date().toISOString().split('T')[0],
        gstType: 'CGST / SGST', paymentTerms: '30 Days',
        expectedDeliveryDate: '', warehouse: '',
        supplierAddress: '', supplierGstNumber: '',
        transporterName: '', vehicleNo: '', lrNumber: '',
        freightAmount: 0, freightGstRate: 0,
    });
    const [lineItems, setLineItems] = useState([{ ...EMPTY_ITEM }]);
    const setH = (k, v) => setHeader(h => ({ ...h, [k]: v }));

    const handleSupplierChange = (supplierId) => {
        setH('supplierId', supplierId);
        if (supplierId) {
            const supplier = suppliers.find(s => s._id === supplierId);
            if (supplier) {
                const addr = [supplier.address, supplier.city, supplier.state, supplier.pincode].filter(Boolean).join(', ');
                setHeader(h => ({
                    ...h,
                    supplierId,
                    gstType: supplier.gstType || 'CGST / SGST',
                    paymentTerms: supplier.paymentTerms || h.paymentTerms,
                    supplierAddress: addr,
                    supplierGstNumber: supplier.gstNumber || '',
                    supplierState: supplier.state || '',
                    supplierContact: supplier.phone || '',
                }));
            }
        } else {
            setHeader(h => ({
                ...h,
                supplierId: '',
                gstType: 'CGST / SGST',
                paymentTerms: '30 Days',
                supplierAddress: '',
                supplierGstNumber: '',
            }));
        }
    };


    useEffect(() => {
        const loadInitialData = async () => {
            try {
                const [supData, itemData, warehouseData] = await Promise.all([
                    getSuppliers({ limit: 200 }),
                    getItems({ limit: 5000, sortBy: 'itemName:asc' }),
                    getPoWarehouseOptions().catch(() => ({ locations: [], defaultWarehouse: '', lastWarehouse: '', suggestedWarehouse: '' })),
                ]);
                setSuppliers(supData.suppliers || []);
                const itemsList = Array.isArray(itemData.data) ? itemData.data : [];
                // Sort by latest created first
                const sorted = [...itemsList].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
                setItems(sorted);
                const locations = Array.isArray(warehouseData?.locations) ? warehouseData.locations : [];
                setWarehouseOptions(locations.map((row) => row.name).filter(Boolean));
                setWarehousePref({
                    defaultWarehouse: warehouseData?.defaultWarehouse || '',
                    lastWarehouse: warehouseData?.lastWarehouse || '',
                    suggestedWarehouse: warehouseData?.suggestedWarehouse || '',
                });

                if (isEdit) {
                    const po = await getPurchaseOrderById(id);
                    setWarehouseSearch(po.warehouse || '');
                    setHeader({
                        poNumber: po.poNumber,
                        status: po.status,
                        supplierId: po.supplierId?._id || po.supplierId,
                        poDate: po.poDate ? po.poDate.split('T')[0] : '',
                        gstType: po.gstType || 'CGST / SGST',
                        paymentTerms: po.paymentTerms || '',
                        expectedDeliveryDate: po.expectedDeliveryDate ? po.expectedDeliveryDate.split('T')[0] : '',
                        warehouse: po.warehouse || '',
                        supplierAddress: po.supplierAddress || '',
                        supplierGstNumber: po.supplierGstNumber || '',
                        transporterName: po.transporterName || '',
                        vehicleNo: po.vehicleNo || '',
                        lrNumber: po.lrNumber || '',
                        freightAmount: po.freightAmount || 0,
                        freightGstRate: po.freightGstRate || 0,
                    });
                    setLineItems(po.items.map(i => ({
                        itemId: i.itemId?._id || i.itemId,
                        itemName: i.itemName,
                        itemCode: i.itemCode,
                        hsnCode: i.hsnCode || '',
                        description: i.description,
                        uom: i.uom,
                        orderedQty: i.orderedQty,
                        rate: i.rate,
                        discountPercent: i.discountPercent || 0,
                        taxPercent: i.taxPercent || 18,
                        itemGroup: i.componentCategory || '',
                        additionalNotes: i.additionalNotes || ''
                    })));
                } else if (warehouseData?.suggestedWarehouse) {
                    setHeader((h) => ({ ...h, warehouse: h.warehouse || warehouseData.suggestedWarehouse }));
                    setWarehouseSearch(warehouseData.suggestedWarehouse);
                }
            } catch (err) {
                toast.error('Failed to load data');
            } finally {
                setLoading(false);
            }
        };
        loadInitialData();
    }, [id, isEdit]);

    // Line item helpers
    const addItem = () => setLineItems(l => [...l, { ...EMPTY_ITEM }]);
    const removeItem = (i) => setLineItems(l => l.filter((_, idx) => idx !== i));
    const setItem = (i, k, v) => setLineItems(prev => prev.map((item, idx) => {
        if (idx !== i) return item;
        const updated = { ...item, [k]: v };
        if (k === 'itemId') {
            const found = items.find(it => it._id === v);
            if (found) {
                updated.itemName = found.itemName;
                updated.itemCode = found.itemCode;
                updated.hsnCode = found.hsnCode || '';
                updated.uom = found.uom || 'NOS';
                updated.rate = found.purchaseRate || 0;
                updated.taxPercent = found.purchaseGst || 18;
                updated.itemGroup = found.itemGroupName || '';
            }
        }
        return updated;
    }));

    // Calculations
    const calcRow = (item) => {
        const gross = fmt(item.orderedQty * item.rate);
        const disc = fmt(gross * (item.discountPercent || 0) / 100);
        const net = fmt(gross - disc);
        const tax = fmt(net * (item.taxPercent || 0) / 100);
        return { gross, disc, net, tax, total: fmt(net + tax) };
    };

    const totals = lineItems.reduce((acc, item) => {
        const c = calcRow(item);
        return {
            itemTaxable: fmt(acc.itemTaxable + c.net),
            itemTax: fmt(acc.itemTax + c.tax),
            discount: fmt(acc.discount + c.disc)
        };
    }, { itemTaxable: 0, itemTax: 0, discount: 0 });

    const freight = Number(header.freightAmount) || 0;
    const freightGstRate = Number(header.freightGstRate) || (lineItems[0]?.taxPercent || 18);
    const freightTax = fmt(freight * freightGstRate / 100);

    const totalTaxable = fmt(totals.itemTaxable + freight);
    const totalTax = fmt(totals.itemTax + freightTax);
    const grandTotal = fmt(totalTaxable + totalTax);

    // ── Keyboard Navigation ───────────────────────────────────────────────
    const handleRowKeyDown = (e, rowIdx, colIdx) => {
        if (e.key === 'ArrowDown') {
            const next = document.querySelector(`[data-row="${rowIdx + 1}"][data-col="${colIdx}"]`);
            if (next) {
                e.preventDefault();
                next.focus();
            } else if (rowIdx === lineItems.length - 1 && lineItems[rowIdx].itemId) {
                addItem();
            }
        } else if (e.key === 'ArrowUp') {
            const prev = document.querySelector(`[data-row="${rowIdx - 1}"][data-col="${colIdx}"]`);
            if (prev) {
                e.preventDefault();
                prev.focus();
            }
        } else if (e.key === 'Enter') {
            const nextColTargets = [1, 2, 3, 4, 5, 6];
            const currentTargetIdx = nextColTargets.indexOf(colIdx);
            
            if (currentTargetIdx < nextColTargets.length - 1) {
                const nextCol = document.querySelector(`[data-row="${rowIdx}"][data-col="${nextColTargets[currentTargetIdx + 1]}"]`);
                if (nextCol) {
                    e.preventDefault();
                    nextCol.focus();
                }
            } else {
                if (rowIdx < lineItems.length - 1) {
                    const nextRowCol1 = document.querySelector(`[data-row="${rowIdx + 1}"][data-col="1"]`);
                    if (nextRowCol1) {
                        e.preventDefault();
                        nextRowCol1.focus();
                    }
                } else {
                    addItem();
                }
            }
        }
    };

    const handleSubmit = async (e) => {

        e.preventDefault();
        if (saving || globalIsSubmitting) return;
        
        if (!header.supplierId) return toast.error('Please select a supplier');
        if (lineItems.some(i => !i.itemId)) return toast.error('Please select item for all rows');

        globalIsSubmitting = true;
        setSaving(true);
        try {
            const payload = {
                ...header,
                status: isEdit ? header.status : 'Ordered',
                freightAmount: Number(header.freightAmount) || 0,
                freightGstRate: Number(header.freightGstRate) || (lineItems[0]?.taxPercent || 18),
                items: lineItems.map(i => ({
                    itemId: i.itemId, itemCode: i.itemCode, itemName: i.itemName,
                    description: i.description, hsnCode: i.hsnCode || '', uom: i.uom,
                    orderedQty: Number(i.orderedQty) || 0, rate: Number(i.rate) || 0,
                    discountPercent: Number(i.discountPercent) || 0, taxPercent: Number(i.taxPercent) || 0,
                    componentCategory: i.itemGroup || '',
                    additionalNotes: i.additionalNotes || '',
                })),
            };
            let result;
            if (isEdit) {
                await updatePurchaseOrder(id, payload);
                toast.success('Purchase Order updated!');
                result = { _id: id };
            } else {
                result = await createPurchaseOrder(payload);
                toast.success(`Purchase Order ${result.poNumber} created!`);
            }
            navigate(PATHS.PURCHASE.ORDER_DETAIL(result?._id));
            setTimeout(() => { globalIsSubmitting = false; }, 2000); // release lock after navigation
        } catch (err) {
            toast.error(err.response?.data?.message || err.message || 'Failed to create PO');
            globalIsSubmitting = false;
            setSaving(false);
        }
    };

    return (
        <div style={{ fontFamily: "'Inter', sans-serif", background: '#f8f9fa', minHeight: '100vh', color: '#1e293b', overflowX: 'hidden' }}>
            <div style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', padding: '12px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                <button
                    type="button"
                    onClick={() => { if (window.confirm('Discard changes?')) navigate(PATHS.PURCHASE.ORDERS); }}
                    style={{ background: 'none', border: 'none', color: '#9ca3af', fontSize: 13, cursor: 'pointer', padding: 0, marginBottom: 6 }}
                >
                    ← Purchase Orders
                </button>
                <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
                    {isEdit ? 'Edit Purchase Order' : 'New Purchase Order'}
                </h1>
            </div>

            <div style={{ padding: '16px 20px', maxWidth: '100%', minWidth: 0, margin: '0 auto', boxSizing: 'border-box' }}>
                {loading ? <BrandedLoader size={120} /> : (
                    <form onSubmit={handleSubmit} style={{ pointerEvents: saving ? 'none' : 'auto', opacity: saving ? 0.7 : 1, minWidth: 0, maxWidth: '100%' }}>
                        <fieldset disabled={saving} style={{ border: 'none', padding: 0, margin: 0, minWidth: 0 }}>
                        <Section title="Order Information">
                            <Grid cols={4}>
                                {isEdit && header.poNumber ? (
                                    <Field label="PO Number">
                                        <input value={header.poNumber} readOnly style={{ ...inp, background: '#f9fafb', fontWeight: 700, color: '#2563eb' }} />
                                    </Field>
                                ) : null}
                                <Field label="PO Date *">
                                    <input type="date" value={header.poDate} onChange={e => setH('poDate', e.target.value)} style={inp} required />
                                </Field>
                                <Field label="Supplier *" style={{ gridColumn: 'span 2' }}>
                                    <select value={header.supplierId} onChange={e => handleSupplierChange(e.target.value)} style={{ ...inp, cursor: 'pointer' }} required>
                                        <option value="">— Select Supplier —</option>
                                        {suppliers.map(s => <option key={s._id} value={s._id}>{s.supplierName} ({s.supplierCode})</option>)}
                                    </select>
                                </Field>
                            </Grid>

                            <button
                                type="button"
                                onClick={() => setMoreDetailsOpen((v) => !v)}
                                style={{ marginTop: 12, padding: 0, border: 'none', background: 'none', color: '#2563eb', fontSize: 12, fontWeight: 650, cursor: 'pointer', textDecoration: 'underline' }}
                            >
                                {moreDetailsOpen ? 'Hide More Details' : 'More Details (Address / Transport)'}
                            </button>
                            {moreDetailsOpen && (
                                <div style={{ marginTop: 12 }}>
                                    <Grid cols={3}>
                                        <Field label="Supplier Address" style={{ gridColumn: 'span 2' }}>
                                            <input value={header.supplierAddress} readOnly style={{ ...inp, background: '#f8fafc', color: '#64748b' }} placeholder="Address will show once supplier is selected" />
                                        </Field>
                                        <Field label="Supplier GST Number">
                                            <input value={header.supplierGstNumber} readOnly style={{ ...inp, background: '#f8fafc', color: '#64748b' }} placeholder="GST Number" />
                                        </Field>
                                        <Field label="Transporter Name">
                                            <input value={header.transporterName} onChange={e => setH('transporterName', e.target.value)} style={inp} placeholder="e.g. Blue Dart" />
                                        </Field>
                                        <Field label="Vehicle No">
                                            <input value={header.vehicleNo} onChange={e => setH('vehicleNo', e.target.value)} style={inp} placeholder="e.g. GJ01AB1234" />
                                        </Field>
                                        <Field label="LR / Bilty No">
                                            <input value={header.lrNumber} onChange={e => setH('lrNumber', e.target.value)} style={inp} placeholder="LR Number" />
                                        </Field>
                                    </Grid>
                                </div>
                            )}
                        </Section>

                        <Section title="Items">
                            <div className={gridStyles.wrap}>
                                <table className={gridStyles.table}>
                                    <thead>
                                        <tr>
                                            <th className={`${gridStyles.th} ${gridStyles.colSr}`}>Sr</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colCode}`}>Item Code</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colDesc}`}>Description</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colGroup}`}>Group</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colHsn}`}>HSN</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colUom}`}>UOM</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colQty} ${gridStyles.center}`}>Qty</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colRate} ${gridStyles.num}`}>Rate</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colTaxable} ${gridStyles.num}`}>Taxable</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colTotal} ${gridStyles.num}`}>Total</th>
                                            <th className={`${gridStyles.th} ${gridStyles.colAction}`}>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lineItems.map((item, i) => {
                                            const c = calcRow(item);
                                            return (
                                                <tr key={i}>
                                                    <td className={`${gridStyles.td} ${gridStyles.colSr}`} style={{ color: '#94a3b8' }}>{i + 1}</td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colCode}`}>
                                                        <SearchableSelect
                                                            options={items.map(it => ({
                                                                value: it._id,
                                                                label: `${it.itemCode} — ${it.itemName || ''}`,
                                                                meta: `${it.itemCode} ${it.itemName || ''} ${it.description || ''} ${it.hsnCode || ''}`
                                                            }))}
                                                            value={item.itemId}
                                                            onChange={v => setItem(i, 'itemId', v)}
                                                            onKeyDown={(e) => handleRowKeyDown(e, i, 1)}
                                                            data-row={i}
                                                            data-col={1}
                                                            style={{ minWidth: 0, maxWidth: '100%' }}
                                                            dropdownMinWidth={280}
                                                            placeholder="Item Code..."
                                                        />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colDesc}`}>
                                                        <input
                                                            value={item.description || item.itemName || ''}
                                                            readOnly
                                                            className={`${gridStyles.inp} ${gridStyles.readonly}`}
                                                            placeholder="Description"
                                                            tabIndex={-1}
                                                        />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colGroup}`}>
                                                        <input value={item.itemGroup} onChange={e => setItem(i, 'itemGroup', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 2)} data-row={i} data-col={2} placeholder="Group" className={gridStyles.inp} />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colHsn}`}>
                                                        <input value={item.hsnCode} onChange={e => setItem(i, 'hsnCode', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 3)} data-row={i} data-col={3} placeholder="HSN" className={gridStyles.inp} />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colUom}`}>
                                                        <input value={item.uom} onChange={e => setItem(i, 'uom', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 4)} data-row={i} data-col={4} className={gridStyles.inp} />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colQty}`}>
                                                        <input type="number" min="0.01" step="0.01" value={item.orderedQty} onChange={e => setItem(i, 'orderedQty', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 5)} data-row={i} data-col={5} className={`no-spin ${gridStyles.tableInpNum}`} style={{ textAlign: 'center' }} />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colRate}`}>
                                                        <input type="number" min="0" step="0.01" value={item.rate} onChange={e => setItem(i, 'rate', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 6)} data-row={i} data-col={6} className={`no-spin ${gridStyles.tableInpNum}`} />
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colTaxable} ${gridStyles.num} ${gridStyles.money}`}>
                                                        ₹{c.net.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colTotal} ${gridStyles.num} ${gridStyles.moneyTotal}`}>
                                                        ₹{c.net.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                                    </td>
                                                    <td className={`${gridStyles.td} ${gridStyles.colAction}`}>
                                                        {lineItems.length > 1 && (
                                                            <button type="button" onClick={() => removeItem(i)} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 14 }} aria-label="Remove item">✕</button>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                            <button type="button" onClick={addItem} className={gridStyles.addBtn}>+ Add Item</button>
                        </Section>

                        <div className={gridStyles.summaryGrid}>
                            <Section title="Terms & Delivery Notes">
                                <Grid cols={1}>
                                    <Field label="Payment Terms">
                                        <input value={header.paymentTerms} onChange={e => setH('paymentTerms', e.target.value)} style={inp} placeholder="e.g. 30 Days, COD" />
                                    </Field>
                                    <Field label="Expected Delivery">
                                        <input type="date" value={header.expectedDeliveryDate} onChange={e => setH('expectedDeliveryDate', e.target.value)} style={inp} />
                                    </Field>
                                    <Field label="Warehouse / Store">
                                        <PurchaseOrderWarehouseField
                                            value={header.warehouse}
                                            search={warehouseSearch}
                                            setSearch={setWarehouseSearch}
                                            options={warehouseOptions}
                                            open={warehouseMenuOpen}
                                            setOpen={setWarehouseMenuOpen}
                                            busy={warehouseBusy}
                                            defaultWarehouse={warehousePref.defaultWarehouse}
                                            lastWarehouse={warehousePref.lastWarehouse}
                                            isEdit={isEdit}
                                            onSelect={(name) => {
                                                setH('warehouse', name);
                                                if (name) setWarehouseSearch(name);
                                                setWarehouseMenuOpen(!name);
                                            }}
                                            onAdd={async (name) => {
                                                const trimmed = String(name || '').trim().replace(/\s+/g, ' ');
                                                if (!trimmed) return toast.error('Enter a Warehouse / Store name');
                                                setWarehouseBusy(true);
                                                try {
                                                    const data = await addPoWarehouse(trimmed);
                                                    const names = (data.locations || []).map((row) => row.name).filter(Boolean);
                                                    setWarehouseOptions(names);
                                                    const savedName = data.location?.name || trimmed;
                                                    setH('warehouse', savedName);
                                                    setWarehouseSearch(savedName);
                                                    setWarehouseMenuOpen(false);
                                                    toast.success(data.alreadyExists ? 'Warehouse / Store already exists' : 'Warehouse / Store saved');
                                                } catch (err) {
                                                    toast.error(err.response?.data?.message || err.message || 'Could not save warehouse');
                                                } finally {
                                                    setWarehouseBusy(false);
                                                }
                                            }}
                                            onSetDefault={async () => {
                                                if (!header.warehouse) return toast.error('Select a Warehouse / Store first');
                                                setWarehouseBusy(true);
                                                try {
                                                    const data = await updatePoWarehousePreference({ defaultWarehouse: header.warehouse });
                                                    setWarehousePref({
                                                        defaultWarehouse: data.defaultWarehouse || '',
                                                        lastWarehouse: data.lastWarehouse || '',
                                                        suggestedWarehouse: data.suggestedWarehouse || '',
                                                    });
                                                    setWarehouseOptions((data.locations || []).map((row) => row.name).filter(Boolean));
                                                    toast.success('Default warehouse saved');
                                                } catch (err) {
                                                    toast.error(err.response?.data?.message || err.message || 'Could not set default warehouse');
                                                } finally {
                                                    setWarehouseBusy(false);
                                                }
                                            }}
                                            onClearDefault={async () => {
                                                setWarehouseBusy(true);
                                                try {
                                                    const data = await updatePoWarehousePreference({ clearDefault: true });
                                                    setWarehousePref({
                                                        defaultWarehouse: data.defaultWarehouse || '',
                                                        lastWarehouse: data.lastWarehouse || '',
                                                        suggestedWarehouse: data.suggestedWarehouse || '',
                                                    });
                                                    toast.success('Default warehouse cleared');
                                                } catch (err) {
                                                    toast.error(err.response?.data?.message || err.message || 'Could not clear default warehouse');
                                                } finally {
                                                    setWarehouseBusy(false);
                                                }
                                            }}
                                        />
                                    </Field>
                                </Grid>
                            </Section>

                            <Section title="Amount Summary">
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: '#64748b' }}>
                                    <span>Item Taxable Amount</span>
                                    <span style={{ color: '#1e293b', fontWeight: 600 }}>₹{totals.itemTaxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 13, color: '#64748b', padding: '4px 0' }}>
                                    <span>Freight / Shipping</span>
                                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                            <input type="number" min="0" step="0.01" value={header.freightAmount} onChange={e => setH('freightAmount', e.target.value)} style={{ ...inp, width: 70, padding: '4px 8px' }} placeholder="Amt" title="Freight Amount" />
                                            <span style={{ fontSize: 10, color: '#94a3b8' }}>@</span>
                                            <input type="number" min="0" max="100" value={header.freightGstRate || (lineItems[0]?.taxPercent || 18)} onChange={e => setH('freightGstRate', e.target.value)} style={{ ...inp, width: 45, padding: '4px 4px', textAlign: 'center' }} placeholder="%" title="Freight GST %" />
                                            <span style={{ fontSize: 10, color: '#94a3b8' }}>%</span>
                                        </div>
                                        <span style={{ color: '#1e293b', fontWeight: 600, minWidth: 70, textAlign: 'right' }}>₹{freight.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, padding: '8px 0', borderTop: '1px dashed #cbd5e1', borderBottom: '1px dashed #cbd5e1', fontSize: 14, color: '#0f172a', fontWeight: 700 }}>
                                    <span>Total Taxable</span>
                                    <span>₹{totalTaxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                </div>

                                {header.gstType === 'IGST' ? (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: '#64748b' }}>
                                        <span>IGST {lineItems[0]?.taxPercent != null ? `${lineItems[0].taxPercent}%` : ''} (+)</span>
                                        <span style={{ color: '#1e293b', fontWeight: 600 }}>₹{totalTax.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                ) : (
                                    <>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: '#64748b' }}>
                                            <span>CGST {lineItems[0]?.taxPercent != null ? `${(Number(lineItems[0].taxPercent) / 2)}%` : ''} (+)</span>
                                            <span style={{ color: '#1e293b', fontWeight: 600 }}>₹{fmt(totalTax / 2).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: '#64748b' }}>
                                            <span>SGST {lineItems[0]?.taxPercent != null ? `${(Number(lineItems[0].taxPercent) / 2)}%` : ''} (+)</span>
                                            <span style={{ color: '#1e293b', fontWeight: 600 }}>₹{fmt(totalTax / 2).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                        </div>
                                    </>
                                )}
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: '#4b5563', fontWeight: 600, borderTop: '1px solid #e2e8f0', paddingTop: 8 }}>
                                    <span>Total Tax Amount</span>
                                    <span>₹{totalTax.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                </div>
                                <div style={{ borderTop: '2px solid #059669', marginTop: 10, paddingTop: 10, display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: 20, color: '#059669' }}>
                                    <span>Total Order Value</span>
                                    <span>₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                                </div>
                            </Section>
                        </div>

                        <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end', marginTop: 8, padding: '16px 0', borderTop: '1px solid #e5e7eb', flexWrap: 'wrap' }}>
                            <button type="button" onClick={() => { if (window.confirm('Discard changes?')) navigate(-1); }}
                                style={{ padding: '10px 24px', borderRadius: 8, background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', cursor: 'pointer', fontWeight: 600 }}>
                                Cancel
                            </button>
                            <button type="submit" disabled={saving}
                                style={{ padding: '10px 28px', borderRadius: 8, background: saving ? '#cbd5e1' : '#2563eb', color: '#fff', border: 'none', cursor: saving ? 'not-allowed' : 'pointer', fontWeight: 700, fontSize: 14, boxShadow: '0 4px 12px rgba(37, 99, 235, 0.2)' }}>
                                {saving ? (isEdit ? 'Updating...' : 'Creating...') : (isEdit ? 'Update Purchase Order' : 'Create Purchase Order')}
                            </button>
                        </div>
                        </fieldset>
                    </form>
                )}
            </div>


        </div>
    );
}

