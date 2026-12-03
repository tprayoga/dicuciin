export type UserRole = 'SUPER_ADMIN' | 'OWNER' | 'ADMIN_OUTLET' | 'CASHIER' | 'OPERATOR' | 'TECHNICIAN' | 'CUSTOMER'

export interface User {
  id: string
  name: string
  email: string | null
  phone: string | null
  role: UserRole
  isActive: boolean
  createdAt: string
  updatedAt: string
  outletUsers?: OutletUserAssignment[]
}

export interface AuthTokens {
  accessToken: string
  refreshToken: string
}

export interface LoginResponse extends AuthTokens {
  user: User
}

export interface Outlet {
  id: string
  name: string
  code: string
  address: string
  phone: string
  openTime: string | null
  closeTime: string | null
  imageUrl: string | null
  latitude: number | null
  longitude: number | null
  isActive: boolean
  createdAt: string
  updatedAt: string
  /** Jumlah staf aktif & mesin (dari GET /outlets). */
  _count?: { iotDevices?: number; outletUsers?: number }
  /** Ringkasan mesin cuci & pengering — dihitung server dengan aturan yang sama dengan aplikasi pelanggan. */
  machineStats?: MachineStats
}

export interface Service {
  id: string
  name: string
  serviceType: string
  machineType: string | null
  capacityKg: number | null
  estimateMinutes: number | null
  basePrice: number | null
  description: string | null
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface Order {
  id: string
  orderNumber: string
  customerId: string | null
  outletId: string
  sourcePlatform: string
  status: OrderStatus
  subtotal: number
  discountAmount: number
  deliveryFee: number
  totalAmount: number
  notes: string | null
  orderDate: string
  createdAt: string
  updatedAt: string
  outlet?: Outlet
  customer?: Customer | null
  items?: OrderItem[]
}

export type OrderStatus =
  | 'DRAFT'
  | 'WAITING_PAYMENT'
  | 'PAID'
  | 'RECEIVED'
  | 'WASHING'
  | 'DRYING'
  | 'IRONING'
  | 'PACKING'
  | 'READY_PICKUP'
  | 'OUT_FOR_DELIVERY'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'REFUNDED'

export interface OrderItem {
  id: string
  orderId: string
  serviceId: string
  serviceName: string
  quantity: number
  unit: string
  pricePerUnit: number
  subtotal: number
  notes: string | null
}

export interface Customer {
  id: string
  userId: string
  memberCode: string
  loyaltyPoints: number
  createdAt: string
  updatedAt: string
  user?: User
}

export interface Promo {
  id: string
  code: string
  name: string
  description: string | null
  bannerUrl: string | null
  promoType: 'PERCENTAGE' | 'FIXED_AMOUNT' | 'CASHBACK' | 'FREE_DELIVERY'
  value: number
  startDate: string
  endDate: string
  quota: number
  usedCount: number
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface Review {
  id: string
  orderId: string | null
  rating: number
  comment: string | null
  source: 'APP' | 'KIOSK'
  isFocused: boolean
  createdAt: string
  customer?: { user?: { name: string } | null } | null
  staff?: { id: string; name: string } | null
  order?: { id: string; orderNumber: string } | null
}

export interface ReviewStats {
  average: number
  total: number
  distribution: Record<string, number>
}

export interface StaffPerformance {
  staffId: string
  name: string
  role: string | null
  totalOrders: number
  totalRevenue: number
  reviewCount: number
  avgRating: number
}

export type BannerPlacement = 'HOME_POPUP' | 'HOME_CAROUSEL'

export interface AppBanner {
  id: string
  title: string
  imageUrl: string
  linkUrl: string | null
  ctaLabel: string | null
  promoId: string | null
  promo?: { code: string; name: string; bannerUrl: string | null } | null
  placement: BannerPlacement
  sortOrder: number
  isActive: boolean
  startDate: string | null
  endDate: string | null
  createdAt: string
  updatedAt: string
}

export interface Kiosk {
  id: string
  outletId: string
  kioskCode: string
  name: string
  location: string | null
  status: 'ACTIVE' | 'INACTIVE' | 'MAINTENANCE'
  lastHeartbeat: string | null
  createdAt: string
  updatedAt: string
  outlet?: Outlet
  deviceId?: string | null
  enrolledAt?: string | null
  isEnrolled?: boolean
  scheduleEnabled?: boolean
  scheduleDays?: number[]
  scheduleOpenTime?: string | null
  scheduleCloseTime?: string | null
  timezone?: string
}

export type MachineAvailability = 'AVAILABLE' | 'RESERVED' | 'IN_USE' | 'MAINTENANCE' | 'OFFLINE'

export interface MachineStats {
  total: number
  available: number
  busy: number
  offline: number
  level: string
  remark: string
}

export interface IotDevice {
  id: string
  /** IOT = status dari perangkat; MANUAL = kondisi diatur admin (tanpa IoT); ALLIANCE = Speed Queen via Alliance. */
  controlMode?: 'IOT' | 'MANUAL' | 'ALLIANCE'
  /** ALLIANCE: id mesin & lokasi di Alliance Laundry Digital. */
  externalMachineId?: string | null
  externalLocationId?: string | null
  outletId: string
  kioskId: string | null
  deviceCode: string
  deviceType: 'KIOSK' | 'DIGITAL_SCALE' | 'RECEIPT_PRINTER' | 'LABEL_PRINTER' | 'SMART_LOCKER' | 'WASHING_MACHINE' | 'DRYER_MACHINE' | 'QR_SCANNER'
  name: string
  manufacturer: string | null
  model: string | null
  firmwareVersion: string | null
  status: 'ONLINE' | 'AVAILABLE' | 'IN_USE' | 'OFFLINE' | 'ERROR' | 'MAINTENANCE'
  /** Status mesin seperti yang dilihat pelanggan (null untuk perangkat non-mesin). */
  availability?: MachineAvailability | null
  lastHeartbeatAt: string | null
  /** Batch 6 (S3): kapasitas (kg) & layanan yang dijalankan mesin. */
  capacityKg?: number | null
  serviceId?: string | null
  service?: { id: string; name: string; machineType: string | null } | null
  createdAt: string
  updatedAt: string
  outlet?: Outlet
}

export interface PaginatedResponse<T> {
  data: T[]
  meta: {
    total: number
    page: number
    limit: number
    totalPages: number
  }
}

export interface OutletUserAssignment {
  outletId: string
  shiftName: string | null
  outlet?: Pick<Outlet, 'id' | 'name' | 'code'>
}

export interface DashboardSummaryResponse {
  totalMachines: number
  totalOutlets: number
  totalStaff: number
  totalRevenueToday: number
  totalPaidOrdersToday: number
  recentOrders: Order[]
  dailySeries: FinanceSummaryPoint[]
}

export interface FinanceSummaryPoint {
  date: string
  revenue: number
  profit: number
}

export interface FinanceSummaryResponse {
  month: string
  outletId: string | null
  totalRevenue: number
  operationalCost: number
  estimatedProfit: number
  totalPaidOrders: number
  dailySeries: FinanceSummaryPoint[]
}

/** Mesin di akun Alliance Laundry Digital (GET /iot/alliance/machines). */
export interface AllianceRemoteMachine {
  id: string
  name: string
  machineNumber?: string
  model?: string
  type: 'WASHER' | 'DRYER' | 'OTHER'
  typeName?: string
  status: string
  lastReportedAt: string | null
  linkedDevice: { id: string; name: string; deviceCode: string; outlet?: { name: string } } | null
}

export interface AllianceRemoteLocation {
  id: string
  name: string
  address?: string
  gatewayOnline: boolean
  gateways: { name: string; status: string; lastUpdate?: string }[]
  machines: AllianceRemoteMachine[]
}
