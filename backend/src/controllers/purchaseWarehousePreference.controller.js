import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import httpStatus from 'http-status';
import {
    getPurchaseWarehouseOptions,
    addPurchaseWarehouseLocation,
    setPurchaseWarehouseDefault,
    clearPurchaseWarehouseDefault,
} from '../services/purchaseWarehousePreference.service.js';

const requireUser = (req) => {
    if (!req.user?._id) throw new ApiError(httpStatus.UNAUTHORIZED, 'Authentication required');
    return req.user._id;
};

export const getWarehouseOptions = asyncHandler(async (req, res) => {
    const userId = requireUser(req);
    const data = await getPurchaseWarehouseOptions(userId);
    res.json(new ApiResponse(200, data, 'Purchase warehouse options fetched'));
});

export const addWarehouseOption = asyncHandler(async (req, res) => {
    const userId = requireUser(req);
    const data = await addPurchaseWarehouseLocation(req.body?.name, userId);
    res.status(data.alreadyExists ? 200 : 201).json(
        new ApiResponse(data.alreadyExists ? 200 : 201, data, data.alreadyExists ? 'Warehouse / Store already exists' : 'Warehouse / Store saved'),
    );
});

export const updateWarehousePreference = asyncHandler(async (req, res) => {
    const userId = requireUser(req);
    if (req.body?.clearDefault === true) {
        const data = await clearPurchaseWarehouseDefault(userId);
        return res.json(new ApiResponse(200, data, 'Default warehouse cleared'));
    }
    const data = await setPurchaseWarehouseDefault(userId, req.body?.defaultWarehouse);
    res.json(new ApiResponse(200, data, 'Default warehouse saved'));
});
