import express from 'express';
import * as poController from '../../controllers/purchaseOrder.controller.js';
import * as poWarehouseController from '../../controllers/purchaseWarehousePreference.controller.js';
import { protect } from '../../middlewares/auth.middleware.js';

const router = express.Router();
router.use(protect);

router.get('/warehouse-options', poWarehouseController.getWarehouseOptions);
router.post('/warehouse-options', poWarehouseController.addWarehouseOption);
router.patch('/warehouse-preference', poWarehouseController.updateWarehousePreference);

router.route('/').get(poController.getPOs).post(poController.createPO);
router.route('/:id')
    .get(poController.getPOById)
    .put(poController.updatePO)
    .delete(poController.deletePO);
router.post('/:id/restore', poController.restorePO);
router.patch('/:id/status', poController.updatePOStatus);

export default router;
