import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderReturnsService } from './order-returns.service';
import { InvoicesModule } from '../invoices/invoices.module';
import { ClientsModule } from '../clients/clients.module';
import { ShipmentsModule } from '../shipments/shipments.module';

@Module({
  imports: [InvoicesModule, ShipmentsModule, ClientsModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderReturnsService],
  exports: [OrdersService],
})
export class OrdersModule {}
