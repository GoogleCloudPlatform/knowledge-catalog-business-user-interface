import React, { useCallback } from "react";
import {
  Box,
  Typography,
  Card,
  CardContent,
  Divider,
  Tooltip,
} from "@mui/material";
import { DateRangeOutlined } from "@mui/icons-material";
import { type GlossaryItem } from "./GlossaryDataType";
import { getIcon } from "./glossaryUIHelpers";
import { getFormattedDateTimeParts } from "../../utils/resourceUtils";
import CardGridTab from "../Common/CardGridTab";

interface GlossariesCategoriesTermsProps {
  mode: "categories" | "terms";
  items: GlossaryItem[];
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  sortBy: "name" | "lastModified";
  sortOrder?: "asc" | "desc";
  onSortByChange: (value: "name" | "lastModified") => void;
  onSortOrderToggle?: () => void;
  onItemClick: (id: string) => void;
}

const getFilterValues = (item: GlossaryItem, property: string): string[] => {
  switch (property) {
    case 'Name': return [item.displayName];
    case 'Description': return [item.description || ''];
    default: return [item.displayName, item.description || ''];
  }
};

const GlossariesCategoriesTerms: React.FC<GlossariesCategoriesTermsProps> = ({
  mode,
  items,
  searchTerm,
  onSearchTermChange,
  sortBy,
  onSortByChange,
  onItemClick,
}) => {
  const label = mode === "categories" ? "categories" : "terms";

  const renderCard = useCallback((item: GlossaryItem) => (
    <Card
      variant="outlined"
      onClick={() => onItemClick(item.id)}
      sx={{
        borderRadius: "16px",
        height: "200px",
        cursor: "pointer",
        transition: "box-shadow 0.2s, border-color 0.2s, transform 0.2s",
        display: "flex",
        flexDirection: "column",
        "&:hover": {
          boxShadow: "0 4px 8px 0 rgba(60,64,67,0.15)",
          borderColor: "#0B57D0",
          transform: "scale(1.02)",
        },
      }}
    >
      <CardContent
        sx={{
          display: "flex",
          flexDirection: "column",
          height: "100%",
          p: "16px",
          "&:last-child": { pb: "16px" },
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "flex-start",
            gap: 1,
            mb: 2.5,
          }}
        >
          {getIcon(item.type, "medium")}
          <Typography
            variant="h6"
            noWrap
            sx={{
              fontFamily: "Google Sans",
              fontSize: "16px",
              fontWeight: 500,
              lineHeight: "24px",
              letterSpacing: "0.15px",
              color: "#1F1F1F",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {item.displayName}
          </Typography>
        </Box>
        <Typography
          variant="body2"
          sx={{
            fontFamily: "Google Sans",
            fontSize: "14px",
            fontWeight: 400,
            lineHeight: "24px",
            color: "#2D2F35",
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 3,
            overflow: "hidden",
            textOverflow: "ellipsis",
            wordBreak: "break-word",
          }}
        >
          {item.description ? item.description : "No description"}
        </Typography>
        <Divider sx={{ mt: "auto", mb: 1 }} />
        <Tooltip title={`Last modified: ${getFormattedDateTimeParts(item.lastModified).date}`}>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              width: "fit-content",
            }}
          >
            <DateRangeOutlined sx={{ fontSize: 16, color: "#979DA2" }} />
            <Typography
              variant="caption"
              sx={{
                fontFamily: '"Product Sans", sans-serif',
                fontWeight: 400,
                fontSize: "14px",
                color: "#979DA2",
                whiteSpace: "nowrap",
              }}
            >
              {getFormattedDateTimeParts(item.lastModified).date}
            </Typography>
          </Box>
        </Tooltip>
      </CardContent>
    </Card>
  ), [onItemClick]);

  return (
    <CardGridTab
      items={items}
      getKey={(item) => item.id}
      searchTerm={searchTerm}
      onSearchTermChange={onSearchTermChange}
      sortBy={sortBy}
      onSortByChange={onSortByChange}
      getFilterValues={getFilterValues}
      placeholder={`Filter ${label}`}
      emptyMessage={`No ${label} available`}
      renderCard={renderCard}
    />
  );
};

export default GlossariesCategoriesTerms;
