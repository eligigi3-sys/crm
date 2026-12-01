import { handleAuth } from './src/auth.js';
import { handleArtista } from './src/artista.js';
import { handleShopping } from './src/shopping.js';
import { handleLeads, handleDashboard } from './src/leads.js';
import { handleGoogle, handleGoogleCallback } from './src/google-calendar.js';
import { handleContacts } from './src/contacts.js';
import { handleEmployees } from './src/employees.js';
import { handleProducts } from './src/products.js';
import { handleAdmin } from './src/admin.js';
import { handleMembers } from './src/members.js';
import { handleSalesDocuments } from './src/sales-documents.js';
import { handleTenantBusinessSettings } from './src/tenant-business-settings.js';
import { handleCustomerBilling, isCustomerBillingRoute } from './src/customer-billing.js';
import { handleStrategicContacts } from './src/strategic-contacts.js';
import { serveHTML } from './src/ui.js';
import { privacyPage } from './src/privacy.js';
import { resolveHostTenant, setHostTenant, unknownTenantPage, inactiveTenantPage } from './src/host.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };

    if (method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    if (path === '/auth/google/callback') {
      return handleGoogleCallback(request, env);
    }

    // עמוד מדיניות פרטיות ציבורי - נדרש לפרסום מסך ההסכמה של Google OAuth
    if (path === '/privacy') {
      return new Response(privacyPage(), {
        headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-cache' },
      });
    }

    // זיהוי העסק לפי ה-subdomain (artista.comics-events.co.il -> tenant 'artista')
    // ה-host tenant מצורף ל-request ו-requireTenantContext משתמש בו לצמצום ההרשאות.
    const hostResolution = await resolveHostTenant(request, env);
    if (hostResolution.slug && !hostResolution.tenant) {
      if (path.startsWith('/api/')) {
        return new Response(JSON.stringify({ error: 'הכתובת לא קיימת במערכת' }), {
          status: 404,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }
      return unknownTenantPage(hostResolution.slug);
    }
    if (hostResolution.tenant && hostResolution.tenant.status !== 'active') {
      if (path.startsWith('/api/')) {
        return new Response(JSON.stringify({ error: 'העסק אינו פעיל' }), {
          status: 403,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }
      return inactiveTenantPage(hostResolution.tenant);
    }
    setHostTenant(request, hostResolution.tenant);

    // כל נתיב GET שאינו API מגיש את אפליקציית ה-SPA - כך לכל עמוד במערכת
    // יש כתובת משלו (/crm/leads, /crm/products וכו') והניווט מתבצע בצד הלקוח.
    // נתיבים עם סיומת קובץ (למשל /favicon.ico) ממשיכים ל-404.
    if (method === 'GET' && !path.startsWith('/api/') && !/\/[^/]*\.[^/]+$/.test(path)) {
      let appHtml = serveHTML();
      // מיתוג האתר לפי העסק שזוהה מה-subdomain - כל אתר נראה כמו אתר עצמאי של העסק,
      // בלי שם או סמל של הפלטפורמה (הדומיין הראשי נשאר עם המיתוג הכללי).
      const hostTenantName = hostResolution.tenant && hostResolution.tenant.name
        ? String(hostResolution.tenant.name).replace(/[<>&"]/g, '')
        : '';
      if (hostTenantName) {
        appHtml = appHtml.split('אטרקציות CRM').join(hostTenantName);
        appHtml = appHtml.split('CRM | אטרקציות לאירועים').join(hostTenantName + ' | ניהול אירועים');
      }
      return new Response(appHtml, {
        headers: {
          'Content-Type': 'text/html;charset=UTF-8',
          // ה-HTML תמיד מתאמת מחדש מול השרת - אחרת דפדפנים ממשיכים להציג גרסה ישנה אחרי פריסה
          'Cache-Control': 'no-cache',
        },
      });
    }

    if (path.startsWith('/api/')) {
      try {
        let response;

        if (path.startsWith('/api/auth')) {
          response = await handleAuth(request, env, path);
        } else if (path.startsWith('/api/admin')) {
          response = await handleAdmin(request, env, path);
        } else if (path.startsWith('/api/tenant-members')) {
          response = await handleMembers(request, env, path);
        } else if (path.startsWith('/api/tenant-business-settings')) {
          response = await handleTenantBusinessSettings(request, env, path);
        } else if (path.startsWith('/api/sales-documents')) {
          response = await handleSalesDocuments(request, env, path);
        } else if (path.startsWith('/api/strategic-contacts')) {
          response = await handleStrategicContacts(request, env, path);
        } else if (path.startsWith('/api/artista')) {
          response = await handleArtista(request, env, path);
        } else if (path.startsWith('/api/dashboard')) {
          response = await handleDashboard(request, env, path);
        } else if (path.startsWith('/api/leads') || path.startsWith('/api/lead-employees')) {
          response = await handleLeads(request, env, path);
        } else if (path.startsWith('/api/google')) {
          response = await handleGoogle(request, env, path);
        } else if (path.startsWith('/api/contacts') && isCustomerBillingRoute(path)) {
          response = await handleCustomerBilling(request, env, path);
        } else if (path.startsWith('/api/contacts')) {
          response = await handleContacts(request, env, path);
        } else if (path.startsWith('/api/employees')) {
          response = await handleEmployees(request, env, path);
        } else if (path.startsWith('/api/products') || path.startsWith('/api/product-purchases') || path.startsWith('/api/inventory')) {
          response = await handleProducts(request, env, path);
        } else if (
          path.startsWith('/api/shopping-lists') ||
          path.startsWith('/api/shopping-items') ||
          path.startsWith('/api/shopping-purchases')
        ) {
          response = await handleShopping(request, env, path);
        } else {
          response = { error: 'Route not found' };
        }

        if (response instanceof Response) {
          const headers = new Headers(response.headers);
          Object.entries(cors).forEach(([key, value]) => headers.set(key, value));
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }

        return new Response(JSON.stringify(response), {
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response('Not Found', { status: 404 });
  },
};
