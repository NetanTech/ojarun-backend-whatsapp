import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import configuration from './config/configuration';
import { validateConfig } from './config/validation';

import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { EmailModule } from './email/email.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { AuthModule } from './auth/auth.module';
import { CustomerAuthModule } from './customer-auth/customer-auth.module';
import { SmsModule } from './sms/sms.module';
import { ProductsModule } from './products/products.module';
import { OrdersModule } from './orders/orders.module';
import { UploadModule } from './upload/upload.module';
import { CustomersModule } from './customers/customers.module';
import { AdminsModule } from './admins/admins.module';
import { InboxModule } from './inbox/inbox.module';
import { PaystackModule } from './paystack/paystack.module';
import { FavoritesModule } from './favorites/favorites.module';
import { MealFavoritesModule } from './meal-favorites/meal-favorites.module';
import { CartModule } from './cart/cart.module';
import { ShoppingListsModule } from './shopping-lists/shopping-lists.module';
import { PromoCodesModule } from './promo-codes/promo-codes.module';
import { AddressesModule } from './addresses/addresses.module';
import { NotificationsModule } from './notifications/notifications.module';
import { RewardsModule } from './rewards/rewards.module';
import { CustomerChatModule } from './customer-chat/customer-chat.module';
import { ReviewsModule } from './reviews/reviews.module';
import { DeliveryModule } from './delivery/delivery.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { WalletModule } from './wallet/wallet.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate: validateConfig,
    }),
    ScheduleModule.forRoot(),
    HealthModule,
    PrismaModule,
    EmailModule,
    SmsModule,
    WhatsappModule,
    PaystackModule,
    WebhooksModule,
    AuthModule,
    CustomerAuthModule,
    ProductsModule,
    OrdersModule,
    UploadModule,
    CustomersModule,
    AdminsModule,
    InboxModule,
    FavoritesModule,
    MealFavoritesModule,
    CartModule,
    ShoppingListsModule,
    PromoCodesModule,
    AddressesModule,
    NotificationsModule,
    RewardsModule,
    CustomerChatModule,
    ReviewsModule,
    DeliveryModule,
    AssignmentsModule,
    WalletModule,
  ],
})
export class AppModule {}
