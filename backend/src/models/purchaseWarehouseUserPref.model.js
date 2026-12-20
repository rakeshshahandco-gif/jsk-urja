import mongoose from 'mongoose';

const purchaseWarehouseUserPrefSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    defaultWarehouse: { type: String, default: '' },
    lastWarehouse: { type: String, default: '' },
}, { timestamps: true });

purchaseWarehouseUserPrefSchema.index({ companyId: 1, userId: 1 }, { unique: true });

const PurchaseWarehouseUserPref = mongoose.model('PurchaseWarehouseUserPref', purchaseWarehouseUserPrefSchema);
export { PurchaseWarehouseUserPref };
