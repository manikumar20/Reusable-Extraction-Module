type PageTransitionLoaderProps = {
  visible: boolean;
};

export const PageTransitionLoader = ({ visible }: PageTransitionLoaderProps) => {
  if (!visible) return null;

  return (
    <div className="page-loader" role="status" aria-live="polite" aria-busy="true" aria-label="Loading">
      <div className="page-loader-orbit" aria-hidden="true">
        <span className="page-loader-ring" />
        <span className="page-loader-ring page-loader-ring-delayed" />
        <span className="page-loader-mark">EQ</span>
      </div>
    </div>
  );
};
