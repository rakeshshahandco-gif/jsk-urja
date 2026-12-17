import express from 'express';
import { protect } from '../../middlewares/auth.middleware.js';
import * as ctrl from '../../controllers/documentAddress.controller.js';

const router = express.Router();
router.use(protect);

// Read-only: Bill To / Ship To choices for Sales Order & Sales Invoice forms
router.get('/customer/:customerId', ctrl.getCustomerAddressBundle);

export default router;
