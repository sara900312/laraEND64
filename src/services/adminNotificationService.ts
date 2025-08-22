import { supabase } from '@/integrations/supabase/client';

interface AdminNotification {
  id: string;
  title: string;
  message: string;
  type: 'new_order' | 'pending_order' | 'store_response' | 'system';
  orderId?: string;
  customerName?: string;
  orderCode?: string;
  timestamp: string;
  isRead: boolean;
  url?: string;
}

export class AdminNotificationService {
  private notifications: AdminNotification[] = [];
  private realtimeChannel: any = null;
  private isListening = false;
  private notificationCallbacks: ((notification: AdminNotification) => void)[] = [];

  constructor() {
    this.loadNotifications();
    this.requestNotificationPermission();
    // تحميل من قاعدة البيانات بعد فترة قصيرة
    setTimeout(() => {
      this.loadFromDatabase();
    }, 1000);
  }

  /**
   * طلب إذن الإشعارات من المستخدم
   */
  async requestNotificationPermission() {
    if ('Notification' in window) {
      if (Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    }
  }

  /**
   * تحميل الإشعارات من localStorage
   */
  private loadNotifications() {
    try {
      const stored = localStorage.getItem('admin_notifications');
      if (stored) {
        this.notifications = JSON.parse(stored);
      }
    } catch (error) {
      console.log('Error loading notifications:', error);
      this.notifications = [];
    }
  }

  /**
   * حفظ الإشعارات في localStorage
   */
  private saveNotifications() {
    try {
      localStorage.setItem('admin_notifications', JSON.stringify(this.notifications));
    } catch (error) {
      console.log('Error saving notifications:', error);
    }
  }

  /**
   * إضافة إشعار جديد
   */
  async addNotification(notification: Omit<AdminNotification, 'id' | 'timestamp' | 'isRead'>) {
    const newNotification: AdminNotification = {
      ...notification,
      id: Date.now().toString(),
      timestamp: new Date().toISOString(),
      isRead: false
    };

    // إضافة للذاكرة المحلية
    this.notifications.unshift(newNotification);

    // الاحتفاظ بـ 100 إشعار فقط
    if (this.notifications.length > 100) {
      this.notifications = this.notifications.slice(0, 100);
    }

    this.saveNotifications();

    // محاولة حفظ في قاعدة البيانات
    await this.saveToDatabase(newNotification);

    this.showBrowserNotification(newNotification);
    this.notifyCallbacks(newNotification);

    return newNotification;
  }

  /**
   * عرض Browser Notification
   */
  private showBrowserNotification(notification: AdminNotification) {
    if ('Notification' in window && Notification.permission === 'granted') {
      const browserNotification = new Notification(notification.title, {
        body: notification.message,
        icon: '/favicon.ico',
        badge: '/favicon.ico',
        tag: notification.orderId ? `order-${notification.orderId}` : notification.id,
        requireInteraction: true,
        data: {
          notificationId: notification.id,
          orderId: notification.orderId,
          url: notification.url
        }
      });

      browserNotification.onclick = () => {
        window.focus();
        if (notification.url) {
          window.location.href = notification.url;
        }
        this.markAsRead(notification.id);
        browserNotification.close();
      };

      // إغلاق تلقائي بعد 8 ثواني
      setTimeout(() => {
        browserNotification.close();
      }, 8000);
    }
  }

  /**
   * بدء الاستماع للطلبيات الجديدة
   */
  startListening() {
    if (this.isListening) return;

    this.realtimeChannel = supabase
      .channel('admin-notifications')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'orders'
        },
        (payload) => {
          const order = payload.new as any;
          this.handleNewOrder(order);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders'
        },
        (payload) => {
          const oldOrder = payload.old as any;
          const newOrder = payload.new as any;
          
          // إشعار عند تغيير الحالة إلى معلق
          if (oldOrder.order_status !== 'pending' && newOrder.order_status === 'pending') {
            this.handlePendingOrder(newOrder);
          }
          
          // إشعار عند استجابة المتجر
          if (oldOrder.store_response_status !== newOrder.store_response_status && newOrder.store_response_status) {
            this.handleStoreResponse(newOrder);
          }
        }
      )
      .subscribe((status) => {
        console.log('📡 Admin notifications channel status:', status);

        if (status === 'SUBSCRIBED') {
          this.isListening = true;
          console.log('✅ Admin notifications started listening');
        } else if (status === 'CHANNEL_ERROR') {
          console.error('❌ خطأ في Real-time: CHANNEL_ERROR');
          this.isListening = false;
          // إعادة المحاولة بعد 5 ثوان
          setTimeout(() => {
            console.log('🔄 إعادة محاولة الاتصال بـ Real-time...');
            this.stopListening();
            this.startListening();
          }, 5000);
        } else if (status === 'TIMED_OUT') {
          console.warn('⏰ انتهت مهلة الاتصال بـ Real-time، إعادة محاولة...');
          this.isListening = false;
          // إعادة المحاولة بعد 3 ثوان
          setTimeout(() => {
            this.stopListening();
            this.startListening();
          }, 3000);
        } else if (status === 'CLOSED') {
          console.log('🔒 تم إغلاق اتصال Real-time');
          this.isListening = false;
        }
      });
  }

  /**
   * إيقاف الاستماع
   */
  stopListening() {
    if (this.realtimeChannel) {
      supabase.removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
      this.isListening = false;
    }
  }

  /**
   * معالجة الطلب الجديد
   */
  private handleNewOrder(order: any) {
    this.addNotification({
      title: '🆕 طلب جديد وصل!',
      message: `طلب من ${order.customer_name} - ${order.order_code || order.id.slice(0, 8)}`,
      type: 'new_order',
      orderId: order.id,
      customerName: order.customer_name,
      orderCode: order.order_code,
      url: `/admin-aa-smn-justme9003?orderId=${order.id}`
    });

    this.playNotificationSound();
  }

  /**
   * معالجة الطلب المعلق
   */
  private handlePendingOrder(order: any) {
    this.addNotification({
      title: '⏳ طلب في انتظار المعالجة',
      message: `طلب ${order.customer_name} يحتاج تعيين - ${order.order_code || order.id.slice(0, 8)}`,
      type: 'pending_order',
      orderId: order.id,
      customerName: order.customer_name,
      orderCode: order.order_code,
      url: `/admin-aa-smn-justme9003?orderId=${order.id}`
    });

    this.playNotificationSound();
  }

  /**
   * ��عالجة استجابة المتجر
   */
  private handleStoreResponse(order: any) {
    const isAccepted = ['available', 'accepted'].includes(order.store_response_status);
    const title = isAccepted ? '✅ قبول طلب' : '❌ رفض طلب';
    const message = `المتجر ${isAccepted ? 'قبل' : 'رفض'} طلب ${order.customer_name}`;

    this.addNotification({
      title,
      message,
      type: 'store_response',
      orderId: order.id,
      customerName: order.customer_name,
      orderCode: order.order_code,
      url: `/admin-aa-smn-justme9003?orderId=${order.id}`
    });

    this.playNotificationSound();
  }

  /**
   * تشغيل صوت التنبيه
   */
  private playNotificationSound() {
    try {
      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);

      oscillator.frequency.setValueAtTime(800, audioContext.currentTime);
      oscillator.frequency.setValueAtTime(600, audioContext.currentTime + 0.1);
      oscillator.frequency.setValueAtTime(800, audioContext.currentTime + 0.2);

      gainNode.gain.setValueAtTime(0.2, audioContext.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.3);

      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.3);
    } catch (error) {
      console.log('Cannot play notification sound:', error);
    }
  }

  /**
   * الحصول على جميع الإشعارات
   */
  getNotifications() {
    return this.notifications;
  }

  /**
   * الحصول على عدد الإشعارات غير المقروءة
   */
  getUnreadCount() {
    return this.notifications.filter(n => !n.isRead).length;
  }

  /**
   * تحديد إشعار كمقروء
   */
  markAsRead(notificationId: string) {
    const notification = this.notifications.find(n => n.id === notificationId);
    if (notification) {
      notification.isRead = true;
      this.saveNotifications();
      this.updateReadStatusInDatabase(notificationId, true);
      this.notifyCallbacks(notification);
    }
  }

  /**
   * تحديد جميع الإشعارات كمقروءة
   * ملاحظة: هذا يحدث محلياً فقط الآن لأن تحديث الحالة يحتاج Edge Function منفصل
   */
  async markAllAsRead() {
    this.notifications.forEach(n => n.isRead = true);
    this.saveNotifications();

    // TODO: إنشاء Edge Function لتحديث حالة القراءة
    console.log('✅ All notifications marked as read locally');
  }

  /**
   * حذف إشعار
   */
  deleteNotification(notificationId: string) {
    this.notifications = this.notifications.filter(n => n.id !== notificationId);
    this.saveNotifications();
  }

  /**
   * مسح جميع الإشعارات
   */
  clearAll() {
    this.notifications = [];
    this.saveNotifications();
  }

  /**
   * إضافة callback للتنبيه عند الإشعارات الجديدة
   */
  onNotification(callback: (notification: AdminNotification) => void) {
    this.notificationCallbacks.push(callback);
  }

  /**
   * إزالة callback
   */
  removeNotificationCallback(callback: (notification: AdminNotification) => void) {
    this.notificationCallbacks = this.notificationCallbacks.filter(cb => cb !== callback);
  }

  /**
   * إشعار جميع الـ callbacks
   */
  private notifyCallbacks(notification: AdminNotification) {
    this.notificationCallbacks.forEach(callback => {
      try {
        callback(notification);
      } catch (error) {
        console.error('Error in notification callback:', error);
      }
    });
  }

  /**
   * حفظ الإشعار باستخدام Edge Function (طريقة آمنة)
   * بدلاً من الإدراج المباشر في قاعدة البيانات
   */
  private async saveToDatabase(notification: AdminNotification) {
    try {
      // استخدام Edge Function بدلاً من INSERT المباشر
      const notificationData = {
        recipient_type: 'admin' as const,
        recipient_id: 'admin',
        title: notification.title,
        message: notification.message,
        order_id: notification.orderId || null
      };

      const { error } = await supabase.functions.invoke('send-notification', {
        body: notificationData
      });

      if (error) {
        console.warn('⚠️ Could not save notification via Edge Function:', error.message);
        // لا نرمي خطأ هنا لأن الإشعار محفوظ محلياً
      } else {
        console.log('✅ Notification saved via Edge Function:', notification.id);
      }
    } catch (error) {
      console.warn('⚠️ Exception saving notification via Edge Function:', error);
    }
  }

  /**
   * تحميل الإشعارات من قاعدة البيانات (قراءة فقط)
   * القراءة مسموحة للفرونت إند
   */
  async loadFromDatabase() {
    try {
      // يمكن استخدام SELECT مباشرة للقراءة
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('recipient_type', 'admin')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        console.warn('⚠️ Could not load notifications from database:', error.message);
        return;
      }

      if (data && data.length > 0) {
        // تحويل البيانات إلى تنسيق AdminNotification
        const dbNotifications: AdminNotification[] = data.map((item, index) => ({
          id: item.id || `db-${index}`,
          title: item.title,
          message: item.message,
          type: 'system' as AdminNotification['type'],
          orderId: item.order_id || undefined,
          customerName: undefined,
          orderCode: undefined,
          url: undefined,
          timestamp: item.created_at,
          isRead: item.read || false
        }));

        // دمج مع الإشعارات المحلية (إزالة المكررات)
        const localIds = new Set(this.notifications.map(n => n.id));
        const newNotifications = dbNotifications.filter(n => !localIds.has(n.id));

        this.notifications = [...this.notifications, ...newNotifications]
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
          .slice(0, 100);

        this.saveNotifications();
        console.log(`📥 Loaded ${newNotifications.length} notifications from database`);
      }
    } catch (error) {
      console.warn('⚠️ Exception loading notifications from database:', error);
    }
  }

  /**
   * تحديث حالة القراءة في قاعد�� البيانات
   */
  private async updateReadStatusInDatabase(notificationId: string, isRead: boolean) {
    // TODO: إنشاء Edge Function لتحديث حالة القراءة بشكل آمن
    console.log(`✅ Notification ${notificationId} marked as ${isRead ? 'read' : 'unread'} locally`);
  }

  /**
   * إضافة إشعار تجريبي
   */
  addTestNotification() {
    this.addNotification({
      title: '🧪 إشعار تجريبي',
      message: 'هذا إشعار تجريبي للتأكد من عمل النظام - تم حفظه في قاعدة البيانات',
      type: 'system',
      url: '/admin-aa-smn-justme9003'
    });
  }

  /**
   * الحصول على حالة الخدمة
   */
  getStatus() {
    return {
      isListening: this.isListening,
      notificationPermission: 'Notification' in window ? Notification.permission : 'not_supported',
      hasNotificationAPI: 'Notification' in window,
      notificationsCount: this.notifications.length,
      unreadCount: this.getUnreadCount()
    };
  }
}

// إنشاء instance واحد للخدمة
export const adminNotificationService = new AdminNotificationService();

export default adminNotificationService;
