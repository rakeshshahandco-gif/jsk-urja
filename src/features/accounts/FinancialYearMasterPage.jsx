import React, { useState, useEffect } from 'react';
import { 
    Plus, 
    Edit2, 
    Trash2, 
    CheckCircle, 
    XCircle, 
    Calendar,
    Settings,
    Star,
    ChevronRight
} from 'lucide-react';
import { 
    Button, 
    Table, 
    Card, 
    Input, 
    Modal, 
    useModal,
    Badge
} from '@/components/ui';
import { 
    getFinancialYears, 
    getFinancialYearDependencies,
    createFinancialYear, 
    updateFinancialYear, 
    deleteFinancialYear,
    setCurrentFinancialYear 
} from '@/services/financialYearApi';
import { useFinancialYear } from '@/contexts/FinancialYearContext';
import toast from 'react-hot-toast';
import moment from 'moment';

const FinancialYearMaster = () => {
    const [fys, setFys] = useState([]);
    const [loading, setLoading] = useState(false);
    const { openModal, closeModal } = useModal();
    const { refreshFYs } = useFinancialYear();

    const fetchFYs = async () => {
        try {
            setLoading(true);
            const response = await getFinancialYears();
            setFys(response.data || []);
        } catch (error) {
            toast.error('Failed to fetch financial years');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchFYs();
    }, []);

    const handleSetCurrent = async (id) => {
        try {
            await setCurrentFinancialYear(id);
            toast.success('Current financial year updated');
            fetchFYs();
            refreshFYs();
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to update current year');
        }
    };

    const handleDelete = async (id) => {
        if (!window.confirm('Are you sure you want to delete this financial year?')) return;
        try {
            await deleteFinancialYear(id);
            toast.success('Financial year deleted');
            fetchFYs();
            refreshFYs();
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to delete');
        }
    };

    const openFYModal = (fy = null) => {
        openModal(FinancialYearForm, {
            fy,
            onSuccess: () => {
                fetchFYs();
                refreshFYs();
                closeModal();
            }
        });
    };

    const columns = [
        {
            header: 'Financial Year',
            accessor: 'name',
            cell: (row) => (
                <div className="flex items-center gap-2">
                    <span className="font-semibold">{row.name}</span>
                    {row.isCurrent && (
                        <Badge variant="success" className="flex items-center gap-1">
                            <Star size={10} fill="currentColor" /> Current
                        </Badge>
                    )}
                </div>
            )
        },
        {
            header: 'Start Date',
            accessor: 'startDate',
            cell: (row) => moment(row.startDate).format('DD-MM-YYYY')
        },
        {
            header: 'End Date',
            accessor: 'endDate',
            cell: (row) => moment(row.endDate).format('DD-MM-YYYY')
        },
        {
            header: 'Status',
            accessor: 'status',
            cell: (row) => (
                <Badge 
                    variant={row.status === 'Active' ? 'success' : row.status === 'Closed' ? 'error' : 'warning'}
                >
                    {row.status}
                </Badge>
            )
        },
        {
            header: 'Actions',
            cell: (row) => (
                <div className="flex gap-2">
                    {!row.isCurrent && row.status === 'Active' && (
                        <Button 
                            size="sm" 
                            variant="outline" 
                            onClick={() => handleSetCurrent(row._id)}
                            title="Set as Current"
                        >
                            <CheckCircle size={14} className="text-green-600" />
                        </Button>
                    )}
                    <Button 
                        size="sm" 
                        variant="ghost" 
                        onClick={() => openFYModal(row)}
                    >
                        <Edit2 size={14} />
                    </Button>
                    {!row.isCurrent && (
                        <Button 
                            size="sm" 
                            variant="ghost" 
                            className="text-red-600 hover:bg-red-50"
                            onClick={() => handleDelete(row._id)}
                        >
                            <Trash2 size={14} />
                        </Button>
                    )}
                </div>
            )
        }
    ];

    return (
        <div className="p-6">
            <div className="flex items-center gap-2 mb-4 text-xs font-medium text-gray-500">
                <span>Account Master</span>
                <ChevronRight size={12} />
                <span className="text-primary-600 font-bold">Financial Year Master</span>
            </div>

            <div className="flex justify-between items-center mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
                        <Calendar className="text-primary-600" />
                        Financial Year Management
                    </h1>
                    <p className="text-gray-500">Manage fiscal years, statuses, and the active working year.</p>
                </div>
                <Button onClick={() => openFYModal()} className="flex items-center gap-2">
                    <Plus size={18} /> Add Financial Year
                </Button>
            </div>

            <Card>
                <Table 
                    columns={columns}
                    data={fys}
                    loading={loading}
                />
            </Card>
        </div>
    );
};

const parseStatutoryIndianFY = (name) => {
    const m = /^(\d{4})-(\d{4})$/.exec(String(name || '').trim());
    if (!m) return null;
    const startYear = Number(m[1]);
    const endYear = Number(m[2]);
    if (endYear !== startYear + 1) return null;
    return {
        startDate: `${startYear}-04-01`,
        endDate: `${endYear}-03-31`,
    };
};

const toYmd = (value) => {
    if (!value) return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
        return value.slice(0, 10);
    }
    return moment.utc(value).format('YYYY-MM-DD');
};

const FinancialYearForm = ({ fy, onSuccess }) => {
    const [formData, setFormData] = useState({
        name: fy?.name || '',
        startDate: fy?.startDate ? toYmd(fy.startDate) : '',
        endDate: fy?.endDate ? toYmd(fy.endDate) : '',
        status: fy?.status || 'Active',
        isCurrent: Boolean(fy?.isCurrent),
        remarks: fy?.remarks || '',
        isExceptionalPeriod: Boolean(fy?.isExceptionalPeriod),
        exceptionJustification: fy?.exceptionJustification || '',
        exceptionEvidenceRef: fy?.exceptionEvidenceRef || '',
        exceptionApproved: false,
        changeReason: '',
    });
    const [deps, setDeps] = useState(null);
    const [validationError, setValidationError] = useState('');

    useEffect(() => {
        let active = true;
        if (fy?._id) {
            getFinancialYearDependencies(fy._id)
                .then((res) => {
                    if (active) setDeps(res?.data || null);
                })
                .catch(() => {});
        }
        return () => { active = false; };
    }, [fy?._id]);

    const statutory = parseStatutoryIndianFY(formData.name);
    const origName = fy?.name || '';
    const origStart = fy?.startDate ? toYmd(fy.startDate) : '';
    const origEnd = fy?.endDate ? toYmd(fy.endDate) : '';
    const datesOrNameChanged = Boolean(
        fy && (
            formData.name.trim() !== origName
            || formData.startDate !== origStart
            || formData.endDate !== origEnd
        )
    );
    const isStatutoryMatch = Boolean(
        statutory
        && formData.startDate === statutory.startDate
        && formData.endDate === statutory.endDate
    );

    const handleNameChange = (val) => {
        const next = { ...formData, name: val };
        if (!fy) {
            const parsed = parseStatutoryIndianFY(val);
            if (parsed) {
                next.startDate = parsed.startDate;
                next.endDate = parsed.endDate;
            }
        }
        setValidationError('');
        setFormData(next);
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setValidationError('');

        if (!statutory) {
            setValidationError('Financial Year name must follow Indian statutory format "YYYY-YYYY" with consecutive years (e.g. 2026-2027).');
            return;
        }
        if (!formData.startDate || !formData.endDate || formData.endDate <= formData.startDate) {
            setValidationError('End Date must be strictly after Start Date.');
            return;
        }
        if (!formData.isExceptionalPeriod && !isStatutoryMatch) {
            setValidationError(
                `Standard Indian FY "${formData.name.trim()}" must be ${statutory.startDate} to ${statutory.endDate}. `
                + 'Enable Exceptional Financial Period only with superadmin legal justification and supporting evidence.'
            );
            return;
        }
        if (formData.isExceptionalPeriod) {
            if (formData.exceptionJustification.trim().length < 15) {
                setValidationError('Exceptional financial period requires a documented legal justification (minimum 15 characters).');
                return;
            }
            if (formData.exceptionEvidenceRef.trim().length < 3) {
                setValidationError('Exceptional financial period requires a supporting evidence/order reference.');
                return;
            }
            if (!formData.exceptionApproved) {
                setValidationError('Please confirm authorized exceptional period approval before saving.');
                return;
            }
        }
        if (datesOrNameChanged && formData.changeReason.trim().length < 5) {
            setValidationError('Please enter a Change Reason (minimum 5 characters) for modifying Financial Year name or dates.');
            return;
        }

        const payload = {
            name: formData.name.trim(),
            startDate: formData.startDate,
            endDate: formData.endDate,
            status: formData.status,
            isCurrent: formData.isCurrent,
            remarks: formData.remarks,
            isExceptionalPeriod: formData.isExceptionalPeriod,
            ...(formData.isExceptionalPeriod ? {
                exceptionJustification: formData.exceptionJustification.trim(),
                exceptionEvidenceRef: formData.exceptionEvidenceRef.trim(),
                exceptionApproved: true,
            } : {}),
            ...(formData.changeReason.trim() ? { changeReason: formData.changeReason.trim() } : {}),
        };

        try {
            if (fy) {
                await updateFinancialYear(fy._id, payload);
                toast.success('Financial year updated');
            } else {
                await createFinancialYear(payload);
                toast.success('Financial year created');
            }
            onSuccess();
        } catch (error) {
            const msg = error.response?.data?.message || 'Operation failed';
            setValidationError(msg);
            toast.error(msg);
        }
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-4">
            {deps?.totalCount > 0 && (
                <div className="p-3 text-xs rounded-md bg-amber-50 border border-amber-200 text-amber-800">
                    Referenced by <strong>{deps.totalCount}</strong> existing record(s)
                    {deps.hasActivePeriodLock ? ' (Active period lock present)' : ''}.
                    Renaming or deleting is blocked; date edits require superadmin authorization and documented reason.
                </div>
            )}
            {validationError && (
                <div className="p-3 text-xs rounded-md bg-red-50 border border-red-200 text-red-700">
                    {validationError}
                </div>
            )}
            <div className="grid grid-cols-1 gap-4">
                <Input 
                    label="Financial Year Name (e.g. 2026-2027)"
                    value={formData.name}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="2026-2027"
                    disabled={Boolean(fy && deps?.totalCount > 0)}
                    required
                />
                <div className="grid grid-cols-2 gap-4">
                    <Input 
                        label="Start Date"
                        type="date"
                        value={formData.startDate}
                        onChange={(e) => { setValidationError(''); setFormData({ ...formData, startDate: e.target.value }); }}
                        required
                    />
                    <Input 
                        label="End Date"
                        type="date"
                        value={formData.endDate}
                        onChange={(e) => { setValidationError(''); setFormData({ ...formData, endDate: e.target.value }); }}
                        required
                    />
                </div>
                {statutory && !isStatutoryMatch && (
                    <div className="text-xs text-amber-700">
                        Indian statutory tax period for <strong>{formData.name.trim()}</strong> is{' '}
                        <strong>{statutory.startDate}</strong> to <strong>{statutory.endDate}</strong>.
                    </div>
                )}
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Status</label>
                    <select 
                        className="w-full border border-gray-300 rounded-md p-2"
                        value={formData.status}
                        onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                    >
                        <option value="Active">Active</option>
                        <option value="Closed">Closed</option>
                        <option value="Archived">Archived</option>
                    </select>
                </div>
                <Input 
                    label="Remarks"
                    value={formData.remarks}
                    onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
                />
                {datesOrNameChanged && (
                    <Input
                        label="Change Reason (Required for date/name changes)"
                        value={formData.changeReason}
                        onChange={(e) => setFormData({ ...formData, changeReason: e.target.value })}
                        placeholder="State reason for Financial Year modification"
                        required
                    />
                )}
                <div className="border-t pt-3 space-y-2">
                    <label className="flex items-center gap-2 text-xs font-medium text-gray-700">
                        <input
                            type="checkbox"
                            checked={formData.isExceptionalPeriod}
                            onChange={(e) => setFormData({ ...formData, isExceptionalPeriod: e.target.checked })}
                        />
                        Exceptional Accounting Period (Superadmin + legal justification required; statutory tax period stays 01-04 to 31-03)
                    </label>
                    {formData.isExceptionalPeriod && (
                        <div className="space-y-2 pl-4 border-l-2 border-amber-300">
                            <Input
                                label="Legal Justification (min 15 chars)"
                                value={formData.exceptionJustification}
                                onChange={(e) => setFormData({ ...formData, exceptionJustification: e.target.value })}
                                placeholder="e.g. Companies Act Sec 2(41) first financial period"
                                required
                            />
                            <Input
                                label="Supporting Evidence Reference"
                                value={formData.exceptionEvidenceRef}
                                onChange={(e) => setFormData({ ...formData, exceptionEvidenceRef: e.target.value })}
                                placeholder="e.g. Board Resolution / ROC Order Ref"
                                required
                            />
                            <label className="flex items-center gap-2 text-xs text-gray-700">
                                <input
                                    type="checkbox"
                                    checked={formData.exceptionApproved}
                                    onChange={(e) => setFormData({ ...formData, exceptionApproved: e.target.checked })}
                                />
                                Confirm authorized superadmin approval for exceptional accounting period
                            </label>
                        </div>
                    )}
                </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
                <Button type="submit" variant="primary">
                    {fy ? 'Update' : 'Create'} Financial Year
                </Button>
            </div>
        </form>
    );
};

export default FinancialYearMaster;
