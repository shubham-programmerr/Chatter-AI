import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

const RoomList = ({ rooms, currentRoomId, onJoinRoom }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [displayedRooms, setDisplayedRooms] = React.useState(rooms.slice(0, 8));
  const [showAll, setShowAll] = React.useState(false);

  React.useEffect(() => {
    if (showAll) {
      setDisplayedRooms(rooms);
    } else {
      setDisplayedRooms(rooms.slice(0, 8));
    }
  }, [rooms, showAll]);

  const canJoinRoom = (room) => {
    // Public rooms and password-protected private rooms are joinable
    if (!room.isPrivate || room.passwordProtected || user?.isAdmin || room.isMember) return true;

    const isOwner = room.owner?._id === user?._id || room.owner?.toString?.() === user?._id;
    const isMember = Array.isArray(room.users) && room.users.some((u) => (u._id || u)?.toString?.() === user?._id);
    return isOwner || isMember;
  };

  const handleRoomClick = (room) => {
    if (canJoinRoom(room)) {
      if (onJoinRoom) {
        onJoinRoom(room._id, room.passwordProtected);
      } else {
        navigate(`/chat/${room._id}`);
      }
    }
  };

  return (
    <div className="space-y-1 md:space-y-0.5">
      <h3 className="text-sm md:text-xs font-bold text-gray-600 dark:text-slate-400 px-2 md:px-3 pt-2 md:pt-3 uppercase tracking-wider">Rooms {rooms.length > 0 && `(${rooms.length})`}</h3>
      {rooms.length === 0 ? (
        <p className="text-gray-500 dark:text-slate-400 text-center py-3 md:py-2 text-sm md:text-xs">No rooms</p>
      ) : (
        <div>
          <div className="space-y-0.5 md:space-y-0 px-1 md:px-1.5">
            {displayedRooms.map((room) => {
              const isCurrentRoom = currentRoomId === room._id;
              const canJoin = canJoinRoom(room);

              return (
                <button
                  key={room._id}
                  onClick={() => handleRoomClick(room)}
                  disabled={!canJoin}
                  className={`w-full text-left px-2 md:px-2.5 py-2 md:py-1.5 rounded-md transition duration-200 text-sm md:text-xs disabled:opacity-50 disabled:cursor-not-allowed ${
                    isCurrentRoom
                      ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-md'
                      : canJoin
                      ? 'text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800 group'
                      : 'text-gray-500 dark:text-slate-500 cursor-not-allowed bg-gray-50 dark:bg-slate-800/40'
                  }`}
                  title={!canJoin ? 'Private room (owner only - no password set)' : room.passwordProtected ? 'Password protected' : ''}
                >
                  <div className="flex items-center gap-1 md:gap-1.5">
                    <p className={`font-semibold truncate flex-1 text-sm ${
                      isCurrentRoom ? '' : 'group-hover:text-blue-600 dark:group-hover:text-blue-400 transition'
                    }`}>
                      #{room.name}
                    </p>
                    {room.isPrivate && (
                      <span className="text-sm flex-shrink-0" title="Private room">🔒</span>
                    )}
                    {room.passwordProtected && (
                      <span className="text-sm flex-shrink-0" title="Password protected">🔐</span>
                    )}
                  </div>
                  <p className={`text-xs truncate opacity-75 ${
                    isCurrentRoom ? 'text-blue-100' : 'text-gray-500 dark:text-slate-400'
                  }`}>
                    {room.description?.substring(0, 25) || 'No desc'}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Load More Button */}
          {rooms.length > 8 && (
            <button
              onClick={() => setShowAll(!showAll)}
              className="w-full text-center px-2 md:px-2.5 py-2 md:py-1.5 text-xs md:text-xs text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 font-semibold rounded-md hover:bg-blue-50 dark:hover:bg-slate-800 transition"
            >
              {showAll ? '➖ Show Less' : `➕ Show More (${rooms.length - 8})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default RoomList;
