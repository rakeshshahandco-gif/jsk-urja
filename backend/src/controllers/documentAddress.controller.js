import mongoose from 'mongoose';
import httpStatus from 'http-status';
import Customer from '../models/customer.model.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { buildCustomerAddressBundle } from '../utils/documentAddress.util.js';

/**
 * GET /document-addresses/customer/:customerId
 * READ-ONLY: Billing snapshot + shipping choices for a customer (Customer Master is never modified here).
 */
export const getCustomerAddressBundle = asyncHandler(async (req, res) => {
    const { customerId } = req.params;
    if (!mongoose.isValidObjectId(customerId)) throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid customer id');
    const customer = await Customer.findById(customerId).lean();
    if (!customer) throw new ApiError(httpStatus.NOT_FOUND, 'Customer not found');
    res.json({ success: true, data: buildCustomerAddressBundle(customer) });
});
