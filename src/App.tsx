import { useEffect, useRef, useState } from 'react';
import { db } from './firebase';
import { collection, addDoc, deleteDoc, doc, getDoc, onSnapshot, query, orderBy } from 'firebase/firestore';
import { History, User, ChevronLeft, ChevronRight, Lock, Trash2, AlertCircle, Send } from 'lucide-react';
import { notifyDiscordTurn, type Driver, type WebhookEvent } from './discordWebhook';
import './App.css';

interface Trip {
  id: string;
  created_at: string;
  driver: Driver;
}

const isSameLocalDay = (isoDate: string, refDate = new Date()) => {
  const d = new Date(isoDate);
  return (
    d.getDate() === refDate.getDate() &&
    d.getMonth() === refDate.getMonth() &&
    d.getFullYear() === refDate.getFullYear()
  );
};

const getNextDriverFromTrips = (tripsList: Trip[]): Driver => {
  if (tripsList.length === 0) return 'Maciej';
  return tripsList[0].driver === 'Maciej' ? 'Michał' : 'Maciej';
};

function App() {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [isAuthorized, setIsAuthorized] = useState(localStorage.getItem('mcd_auth') === 'true');
  const [isSubmittingTrip, setIsSubmittingTrip] = useState(false);
  const [isSendingDiscord, setIsSendingDiscord] = useState(false);
  const [discordStatus, setDiscordStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    // Subscribe to realtime updates (replaces fetchTrips + channel subscription)
    const tripsQuery = query(collection(db, 'trips'), orderBy('created_at', 'desc'));
    const unsubscribe = onSnapshot(tripsQuery, (snapshot) => {
      const tripsData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Trip[];
      setTrips(tripsData);
      setLoading(false);
    }, (error) => {
      console.error('Error fetching trips:', error);
      setLoading(false);
    });
    
    // Automatic heartbeat for already authorized users with IP tracking
    const recordVisit = async () => {
      if (isAuthorized) {
        try {
          const ipRes = await fetch('https://api.ipify.org?format=json');
          const { ip } = await ipRes.json();
          
          await addDoc(collection(db, 'activity_log'), { 
            event_type: 'page_visit', 
            user_agent: navigator.userAgent,
            ip_address: ip,
            created_at: new Date().toISOString()
          });
        } catch {
          // Fallback without IP if API fails
          await addDoc(collection(db, 'activity_log'), { 
            event_type: 'page_visit', 
            user_agent: navigator.userAgent,
            created_at: new Date().toISOString()
          });
        }
      }
    };

    recordVisit();

    return () => {
      unsubscribe();
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, [isAuthorized]);

  const showDiscordStatus = (type: 'success' | 'error', text: string) => {
    setDiscordStatus({ type, text });
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setDiscordStatus(null);
      statusTimerRef.current = null;
    }, 5000);
  };

  const sendDiscordUpdate = async (params: {
    event: WebhookEvent;
    nextDriver: Driver;
    tripsTodayCount: number;
    actorDriver?: Driver;
    previousTrip?: { driver: Driver; created_at: string };
  }) => {
    setIsSendingDiscord(true);
    try {
      await notifyDiscordTurn(params);
      showDiscordStatus('success', `Wysłano na #ktojedzie (kolej: ${params.nextDriver})`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Nieznany błąd';
      console.error('Discord webhook error:', error);
      showDiscordStatus('error', `Discord: ${msg}`);
    } finally {
      setIsSendingDiscord(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    
    try {
      const docRef = doc(db, 'secrets', 'access_password');
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) {
        alert('Brak konfiguracji hasła w bazie!');
        setLoading(false);
        return;
      }

      if (password === docSnap.data().value) {
        setIsAuthorized(true);
        localStorage.setItem('mcd_auth', 'true');
        
        // Heartbeat with IP
        let ip = '';
        try {
          const res = await fetch('https://api.ipify.org?format=json');
          ip = (await res.json()).ip;
        } catch {
          // Ignore IP lookup failure
        }

        await addDoc(collection(db, 'activity_log'), { 
          event_type: 'login', 
          user_agent: navigator.userAgent,
          ip_address: ip,
          created_at: new Date().toISOString()
        });
      } else {
        alert('Błędne hasło!');
      }
    } catch (err) {
      alert('Błąd połączenia z bazą haseł!');
      console.error(err);
    }
    setLoading(false);
  };

  const addTrip = async (driver: Driver) => {
    if (isSubmittingTrip) return;
    if (tripsToday.length >= 2) {
      alert('Osiągnięto limit 2 wyjazdów na dziś!');
      return;
    }
    setIsSubmittingTrip(true);
    try {
      await addDoc(collection(db, 'trips'), { 
        driver,
        created_at: new Date().toISOString()
      });

      const nextDriver: Driver = driver === 'Maciej' ? 'Michał' : 'Maciej';
      await sendDiscordUpdate({
        event: 'trip_added',
        nextDriver,
        actorDriver: driver,
        tripsTodayCount: tripsToday.length + 1,
      });
      
      // Heartbeat with IP
      let ip = '';
      try {
        const res = await fetch('https://api.ipify.org?format=json');
        ip = (await res.json()).ip;
      } catch {
        // Ignore IP lookup failure
      }

      await addDoc(collection(db, 'activity_log'), { 
        event_type: `trip_added_${driver.toLowerCase()}`, 
        user_agent: navigator.userAgent,
        ip_address: ip,
        created_at: new Date().toISOString()
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      alert('Błąd bazy: ' + msg);
    } finally {
      setIsSubmittingTrip(false);
    }
  };

  const deleteTrip = async (id: string) => {
    if (!confirm('Czy na pewno chcesz cofnąć ten wyjazd?')) return;
    const deletedTrip = trips.find((t) => t.id === id);
    const remainingTrips = trips.filter((t) => t.id !== id);
    try {
      await deleteDoc(doc(db, 'trips', id));

      const nextDriver = getNextDriverFromTrips(remainingTrips);
      const remainingTodayCount = remainingTrips.filter((t) => isSameLocalDay(t.created_at)).length;
      await sendDiscordUpdate({
        event: 'trip_undone',
        nextDriver,
        actorDriver: deletedTrip?.driver,
        tripsTodayCount: remainingTodayCount,
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      alert('Błąd podczas usuwania: ' + msg);
    }
  };

  const tripsToday = trips.filter((t) => isSameLocalDay(t.created_at));

  // Logika Kalendarza
  const getDaysInMonth = (date: Date) => {
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const offset = firstDay === 0 ? 6 : firstDay - 1;
    return { days, offset, year, month };
  };

  const { days, offset, year, month } = getDaysInMonth(currentMonth);
  const daysArray = Array.from({ length: days }, (_, i) => i + 1);
  const emptyDays = Array.from({ length: offset }, (_, i) => i);

  const getTripsForDay = (day: number) => {
    return trips.filter(t => {
      const d = new Date(t.created_at);
      return d.getDate() === day && d.getMonth() === month && d.getFullYear() === year;
    });
  };

  if (loading) return <div className="loading">Wchodzę do garażu...</div>;

  if (!isAuthorized) {
    return (
      <div className="app-container auth-screen">
        <div className="card">
          <Lock size={48} className="auth-icon" />
          <h2>Zaloguj się</h2>
          <form onSubmit={handleLogin}>
            <input 
              type="password" 
              value={password} 
              onChange={(e) => setPassword(e.target.value)} 
              placeholder="Hasło dostępowe"
              autoFocus
            />
            <button type="submit" className="maciej-btn">Odblokuj</button>
          </form>
        </div>
      </div>
    );
  }

  const canUndo = (createdAt: string) => {
    const tripTime = new Date(createdAt).getTime();
    const now = new Date().getTime();
    const diffInHours = (now - tripTime) / (1000 * 60 * 60);
    return diffInHours <= 12;
  };

  const nextPerson = getNextDriverFromTrips(trips);
  const limitReached = tripsToday.length >= 2;
  const today = new Date();
  const isCurrentMonth = currentMonth.getMonth() === today.getMonth() && currentMonth.getFullYear() === today.getFullYear();

  return (
    <div className="app-container">
      <header>
        <h1>DRIVE TRACKER</h1>
      </header>

      <div className="card main-card">
        <div className="next-turn-box">
          <div className="next-label">TERAZ KOLEJ NA:</div>
          <div className={`next-name ${nextPerson.toLowerCase()}`}>{nextPerson}</div>
          <button
            type="button"
            className="discord-btn"
            disabled={isSendingDiscord}
            title="Wyślij przypomnienie o aktualnej kolejce na #ktojedzie"
            onClick={() =>
              sendDiscordUpdate({
                event: 'manual_ping',
                nextDriver: nextPerson,
                tripsTodayCount: tripsToday.length,
                previousTrip: trips[0]
                  ? { driver: trips[0].driver, created_at: trips[0].created_at }
                  : undefined,
              })
            }
          >
            <Send size={14} />
            {isSendingDiscord ? 'Wysyłanie...' : 'Wyślij przypomnienie'}
          </button>
          {discordStatus && (
            <div className={`discord-status ${discordStatus.type}`}>
              {discordStatus.text}
            </div>
          )}
        </div>

        <div className="registration-section">
          <h2 className="section-title">
            {limitReached ? 'LIMIT WYJAZDÓW OSIĄGNIĘTY' : 'KTO DZISIAJ POJECHAŁ?'}
          </h2>
          
          {limitReached ? (
            <div className="limit-msg">
              <AlertCircle size={20} />
              <span>Zrobiliście już oba wyjazdy!</span>
            </div>
          ) : (
            <div className="actions main-actions">
              <button className="maciej-btn" disabled={isSubmittingTrip} onClick={() => addTrip('Maciej')}>Maciej</button>
              <button className="michal-btn" disabled={isSubmittingTrip} onClick={() => addTrip('Michał')}>Michał</button>
            </div>
          )}
          <div className="daily-counter">Dzisiaj: <strong>{tripsToday.length}</strong> / 2</div>
        </div>

        <button 
          className="calendar-toggle"
          onClick={() => setIsCalendarOpen(!isCalendarOpen)}
        >
          {isCalendarOpen ? 'Ukryj kalendarz' : 'Widok kalendarza'}
        </button>

        {isCalendarOpen && (
          <div className="calendar-section">
            <div className="calendar-header">
              <button onClick={() => setCurrentMonth(new Date(year, month - 1))}><ChevronLeft size={20}/></button>
              <h3>{currentMonth.toLocaleString('pl-PL', { month: 'long', year: 'numeric' })}</h3>
              <button onClick={() => setCurrentMonth(new Date(year, month + 1))}><ChevronRight size={20}/></button>
            </div>
            
            <div className="calendar-grid">
              {['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So', 'Nd'].map(d => <div key={d} className="weekday">{d}</div>)}
              {emptyDays.map(i => <div key={`e-${i}`} className="day empty"></div>)}
              {daysArray.map(day => {
                const dayTrips = getTripsForDay(day);
                const isToday = isCurrentMonth && day === today.getDate();
                return (
                  <div key={day} className={`day ${isToday ? 'today' : ''}`}>
                    <span className="day-number">{day}</span>
                    <div className="dots">
                      {dayTrips.map(t => (
                        <div key={t.id} className={`dot ${t.driver === 'Maciej' ? 'blue' : 'yellow'}`}></div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="legend">
              <span className="legend-item"><div className="dot blue"></div> Maciej</span>
              <span className="legend-item"><div className="dot yellow"></div> Michał</span>
            </div>
          </div>
        )}

        <div className="history">
          <h3><History size={14} /> Ostatnie wyjazdy:</h3>
          <div className="history-list">
            {trips.slice(0, 5).map((trip, index) => (
              <div key={trip.id} className="history-item">
                <div className="history-main-info">
                  <div className="history-name-box">
                    <User size={12} /> 
                    <span className={trip.driver.toLowerCase()}>{trip.driver}</span>
                  </div>
                  <span className="history-date">
                    {new Date(trip.created_at).toLocaleDateString('pl-PL', {day:'2-digit', month:'2-digit'})}
                    {' '}{new Date(trip.created_at).toLocaleTimeString('pl-PL', {hour:'2-digit', minute:'2-digit'})}
                  </span>
                </div>
                {index === 0 && canUndo(trip.created_at) && (
                  <button 
                    className="undo-btn" 
                    onClick={() => deleteTrip(trip.id)}
                    title="Cofnij ten wyjazd"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
