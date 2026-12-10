import {createHash,timingSafeEqual} from 'node:crypto';

const hash=value=>createHash('sha256').update(value).digest();

export function dashboardAuthentication(env=process.env){
 const user=env.PULSE_DASHBOARD_USER;
 const passwordHash=env.PULSE_DASHBOARD_PASSWORD_SHA256;
 if(user===undefined&&passwordHash===undefined)return null;
 if(!/^[A-Za-z0-9._-]{1,64}$/.test(user??'')||!/^[0-9a-f]{64}$/i.test(passwordHash??''))
  throw Error('Set both PULSE_DASHBOARD_USER and a 64-character hexadecimal PULSE_DASHBOARD_PASSWORD_SHA256');
 const expectedUser=hash(user);
 const expectedPassword=Buffer.from(passwordHash,'hex');

 return (req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});
  if(req.get('X-Forwarded-Proto')!=='https')return res.sendStatus(403);
  res.set('Strict-Transport-Security','max-age=31536000');
  const encoded=req.get('Authorization')?.match(/^Basic ([A-Za-z0-9+/]+={0,2})$/i)?.[1];
  if(encoded){
   const value=Buffer.from(encoded,'base64').toString('utf8');
   const separator=value.indexOf(':');
   if(separator>=0){
    const sameUser=timingSafeEqual(hash(value.slice(0,separator)),expectedUser);
    const samePassword=timingSafeEqual(hash(value.slice(separator+1)),expectedPassword);
    if(sameUser&&samePassword)return next();
   }
  }
  res.set('WWW-Authenticate','Basic realm="PulsePilot", charset="UTF-8"').sendStatus(401);
 };
}
