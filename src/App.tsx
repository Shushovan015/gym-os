import Navbar from "./components/Navbar";
import AppRoutes from "./routes/AppRoutes";
import GlobalLoader from "./components/GlobalLoader";
import ToastHost from "./components/ToastHost";
import Footer from "./pages/Footer";
import ScrollToTop from "./components/ScrollToTop";
import { useLocation } from "react-router-dom";
export default function App() {
    const location = useLocation();
    const isPrivateRoute = /^\/(admin|studio)(\/|$)/.test(location.pathname);
    return (<div className={isPrivateRoute ? "min-h-screen" : "public-site min-h-screen"}>
      <ScrollToTop />
      {!isPrivateRoute ? <Navbar /> : null}
      <GlobalLoader />
      {isPrivateRoute ? <AppRoutes /> : <main className="w-full pb-10"><AppRoutes /></main>}
      {!isPrivateRoute ? <Footer /> : null}
      <ToastHost />
    </div>);
}
