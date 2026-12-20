import mongoose from 'mongoose';

const purchaseWarehouseLocationSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

purchaseWarehouseLocationSchema.index({ companyId: 1, nameKey: 1 }, { unique: true });

const PurchaseWarehouseLocation = mongoose.model('PurchaseWarehouseLocation', purchaseWarehouseLocationSchema);
export { PurchaseWarehouseLocation };
